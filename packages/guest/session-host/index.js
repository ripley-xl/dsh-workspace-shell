import { createHash } from 'node:crypto';
import { createSessionHostRegistry, persistenceRoot, sessionIds, sessionHostError } from '../src/host/session-hosts.js';
import { createSessionViewBroker } from '../src/host/session-views.js';
import { createTurnEndTracker } from '../src/host/turn-end.js';
import { createJobStore } from '../src/host/jobs.js';
import { createAuthenticatedUrlSource } from '../src/host/authenticated-url.js';

export { createJobStore };

export const inject = ['connection', 'profileContext', 'loader', 'agents', 'sessionPersistence'];

export async function readSessionHostInput(request) {
  if (!(request.headers.get('content-type') ?? '').startsWith('application/json')) throw sessionHostError('SESSION_HOST_INVALID_INPUT');
  const reader = request.body?.getReader();
  if (!reader) throw sessionHostError('SESSION_HOST_INVALID_INPUT');
  let size = 0;
  const chunks = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 64 * 1024) throw sessionHostError('SESSION_HOST_INVALID_INPUT');
      chunks.push(value);
    }
    const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw sessionHostError('SESSION_HOST_INVALID_INPUT');
    return input;
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

export async function apply(ctx) {
  const broker = createSessionViewBroker();
  ctx.effect(() => () => broker.dispose(), 'workspace session views');
  // The attach hand-off needs this Host's page URL with whatever credential its
  // authentication provider publishes; DSH 0.3 no longer offers
  // `ctx.connection.authenticatedUrl`, so the announced entry URL is the source.
  // The Web Server row can mount after this plugin (0.3 boots Client-oriented
  // rows in a different order), so the source learns its origin on demand; its
  // listener is installed now, before the Web App announces itself.
  const attachSource = createAuthenticatedUrlSource(ctx, () => {
    try { return ctx.get('webServer')?.getOrigin() ?? null; } catch { return null; }
  });
  ctx.effect(() => () => attachSource.dispose(), 'workspace session Host attach URL');
  // /tmp keeps Unix socket names below the platform limit even with long home paths.
  const scope = createHash('sha256').update(ctx.profileContext.home).digest('hex').slice(0, 16);
  const registry = await createSessionHostRegistry({
    directory: `/tmp/dsh-workspace-${process.getuid()}-${scope}`,
    storageRoot: persistenceRoot(ctx),
    profile: ctx.profileContext.name,
    owns: (id) => Boolean(ctx.agents.get(id)),
    attachUrl: () => attachSource.url(),
    views: (windowId) => broker.list(windowId),
    command: (viewId, command, signal) => broker.command(viewId, command, signal),
  });
  ctx.effect(() => () => registry.dispose(), 'workspace session Host registration');
  ctx.provide('workspaceSessionHosts', registry);
  // Notifications need what the status store cannot say: the final reply text and
  // whether the Turn failed. The page asks for it when it sees a Turn settle.
  const turnEnds = createTurnEndTracker({ subscribe: (listener) => ctx.on('session/event', listener) });
  ctx.effect(() => () => turnEnds.dispose(), 'workspace notification turn ends');
  // Status, attach, views and command wait on other windows and other Hosts —
  // up to 65 s for a cross-window navigation. They run as jobs so the request
  // returns immediately and the outcome is read back through job/get.
  const jobs = createJobStore({
    codeOf: (cause) => cause?.safe === true && /^[A-Z][A-Z0-9_]{0,63}$/u.test(cause.code) ? cause.code : 'SESSION_HOST_UNAVAILABLE',
  });
  ctx.effect(() => () => jobs.dispose(), 'workspace session Host jobs');
  const routes = {
    'turn-end': (input) => {
      const sessionId = typeof input.sessionId === 'string' ? input.sessionId : '';
      if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(sessionId)) throw sessionHostError('SESSION_HOST_INVALID_INPUT');
      return turnEnds.read(sessionId);
    },
    'job/get': (input) => {
      const job = jobs.get(input.id);
      if (!job) throw sessionHostError('SESSION_HOST_JOB_NOT_FOUND');
      return job;
    },
    'job/cancel': (input) => ({ cancelled: jobs.cancel(input.id) }),
    status: (input, signal) => registry.lookup(sessionIds(input.sessionIds), signal),
    attach: (input, signal) => registry.attach(input.instanceId, input.sessionId, signal),
    views: (input, signal) => registry.views(input.instanceId, input.windowId, signal),
    command: (input, signal) => registry.command(input.instanceId, input.viewId, input.command, signal),
    'view/update': (input) => ({ host: registry.describe(), ...broker.update(input) }),
    'view/ack': (input) => broker.acknowledge(input),
    'view/remove': (input) => { broker.remove(input.viewId); return { removed: true }; },
  };
  const jobRoutes = new Set(['status', 'attach', 'views', 'command']);
  const jsonHeaders = { 'cache-control': 'no-store' };
  for (const [name, handle] of Object.entries(routes)) ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/workspace-session-hosts/' + name, methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      try {
        const input = await readSessionHostInput(request);
        if (jobRoutes.has(name)) {
          const id = jobs.start('session-host:' + name, (signal) => handle(input, signal));
          return Response.json({ ok: true, job: { id } }, { status: 202, headers: jsonHeaders });
        }
        const result = await handle(input, request.signal);
        return Response.json({ ok: true, result }, { headers: jsonHeaders });
      } catch (error) {
        return Response.json({ ok: false, error: { code: error?.safe ? error.code : 'SESSION_HOST_UNAVAILABLE' } }, { status: 400, headers: jsonHeaders });
      }
    },
  }), 'workspace session ' + name);
}
