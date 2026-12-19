import path from 'node:path';

import { getLogger } from '../logging.js';
import { ConnectionStore } from './store.js';
import { SshRemoteService } from './service.js';
import { createJobStore } from './jobs.js';
import { DEFAULT_PROFILE_ID, normalizeProfileId } from './profiles.js';
import { SshRemoteError } from './ssh/errors.js';
import { publicError, safeMessage } from './diagnostics.js';
import { readLocalGuestPackage } from './local-guest.js';
import { createAutoSyncCoordinator } from './auto-sync/coordinator.js';

const log = getLogger('ssh-remote.http');
const JSON_HEADERS = { 'cache-control': 'no-store' };
const MAX_BODY_BYTES = 128 * 1024;
const POLL_ROUTES = new Set([
  '/api/ssh-remote/events',
  '/api/ssh-remote/job/get',
  '/api/ssh-remote/status',
  '/api/ssh-remote/web/list',
  '/api/ssh-remote/web/discovered',
  '/api/ssh-remote/sync/state',
  '/api/ssh-remote/ssh-hosts',
]);

function json(value, status = 200) {
  return Response.json(value, { status, headers: JSON_HEADERS });
}

function httpStatus(code) {
  if (code === 'HOST_NOT_FOUND' || code === 'REMOTE_JOB_NOT_FOUND') return 404;
  if (code === 'SERVICE_DISPOSED') return 503;
  if (code === 'SYNC_CONFIRMATION_REQUIRED' || code === 'HOST_BUSY'
    || code === 'HOST_NOT_CONNECTED' || code === 'PROFILE_NOT_WEB' || code === 'REMOTE_INSTANCE_UNAVAILABLE'
    || code === 'UPGRADE_BUSY' || code === 'UPGRADE_RUNTIME_UNAVAILABLE'
    || code === 'UPGRADE_UNSUPPORTED_PROFILE' || code === 'UPGRADE_PROFILE_UNAVAILABLE') return 409;
  if (code === 'OPERATION_TIMEOUT') return 504;
  if (code?.startsWith('SSH_') || code?.startsWith('REMOTE_') || code === 'CREDENTIAL_UNAVAILABLE') return 502;
  return 400;
}

/**
 * Records every failed route call: HTTP method, path, error code, message and
 * stack. The client only maps a fixed set of codes, so a code it does not know
 * shows up as the generic "request failed" banner; both the code and the stack
 * are needed to tell which call broke.
 */
async function recordRouteFailure(request, cause) {
  try {
    log.error(safeMessage(cause), {
      event: 'http.route.failed',
      method: request.method,
      path: new URL(request.url).pathname,
      code: typeof cause?.code === 'string' ? safeMessage(cause.code).slice(0, 64) : null,
      error: cause,
    });
  } catch { /* Diagnostics never change the response. */ }
}

function routeContext(input) {
  const context = {};
  if (!input || typeof input !== 'object') return context;
  const hostId = typeof input.hostId === 'string' ? input.hostId : undefined;
  const profileId = typeof input.profileId === 'string' ? input.profileId : undefined;
  const instanceId = typeof input.instanceId === 'string' ? input.instanceId : undefined;
  const action = typeof input.action === 'string' ? input.action : undefined;
  if (hostId) context.hostId = hostId;
  if (profileId) context.profileId = profileId;
  if (instanceId) context.instanceId = instanceId;
  if (action) context.action = action;
  return context;
}

function jobCode(cause) {
  const code = publicError(cause)?.code;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/u.test(code) ? code : 'REMOTE_OPERATION_FAILED';
}

function errorResponse(cause) {
  const error = publicError(cause) ?? { code: 'REMOTE_OPERATION_FAILED', message: 'The SSH Remote operation failed.' };
  return json({ ok: false, error }, httpStatus(error.code));
}

async function body(request) {
  if (!request.body) return {};
  const length = Number(request.headers.get('content-length'));
  if (Number.isFinite(length) && length > MAX_BODY_BYTES) {
    await request.body.cancel();
    throw new SshRemoteError('INVALID_REQUEST', 'The request body is too large.');
  }
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        await reader.cancel();
        throw new SshRemoteError('INVALID_REQUEST', 'The request body is too large.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const text = new TextDecoder().decode(bytes);
  try {
    const value = text.trim() ? JSON.parse(text) : {};
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object');
    return value;
  } catch {
    throw new SshRemoteError('INVALID_REQUEST', 'The request body must be a JSON object.');
  }
}

function hostId(input) {
  const value = input.hostId ?? input.id;
  if (typeof value !== 'string' || value.length === 0) throw new SshRemoteError('INVALID_REQUEST', 'hostId is required.');
  return value;
}

function instanceId(input) {
  const value = input.instanceId;
  if (typeof value !== 'string' || value.length === 0) throw new SshRemoteError('INVALID_REQUEST', 'instanceId is required.');
  return value;
}

function profileId(input) {
  const value = input.profileId ?? input.profile;
  if (value === undefined) return DEFAULT_PROFILE_ID;
  try {
    return normalizeProfileId(value);
  } catch {
    throw new SshRemoteError('INVALID_REQUEST', 'profileId must be a profile identifier of at most 128 characters.');
  }
}

async function dshVersion(ctx) {
  const bundles = await ctx.pluginManager.listBundles();
  const available = bundles.filter((bundle) => bundle.enabled !== false
    && bundle.availability !== 'missing'
    && typeof bundle.version === 'string'
    && bundle.version.length > 0);
  return available.find((bundle) => bundle.name === '@deepseek-ai/dsh-web-app')?.version
    ?? available.find((bundle) => bundle.name === '@deepseek-ai/dsh-base')?.version
    ?? null;
}

/**
 * Ordered event log polled by clients. Every event reaches a client at most once
 * through a cursor, so no request stays open: DSH Desktop drains in-flight /api
 * requests before an update, and an open stream would never let that drain finish.
 */
function createEventChannel(service, { maxEvents = 256 } = {}) {
  const log = [];
  let seq = 0;
  let disposed = false;
  const push = (event, data) => {
    if (disposed) return;
    seq += 1;
    log.push({ seq, event, data });
    if (log.length > maxEvents) log.splice(0, log.length - maxEvents);
  };
  const subscriptions = [
    ['connection', (value) => push('connection', value)],
    ['removed', (value) => push('removed', value)],
    ['operation', (value) => push('operation', value)],
  ];
  for (const [name, listener] of subscriptions) service.on(name, listener);
  const interactionListener = (value) => push('interaction', value);
  const interactionEndedListener = (value) => push('interaction-ended', value);
  service.interactions.on('interaction', interactionListener);
  service.interactions.on('interaction-ended', interactionEndedListener);
  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const [name, listener] of subscriptions) service.off(name, listener);
      service.interactions.off('interaction', interactionListener);
      service.interactions.off('interaction-ended', interactionEndedListener);
      log.length = 0;
    },
    /**
     * Read the events after `cursor`, or the opening status snapshot when the
     * caller has no cursor yet. Returns at once; never waits for new events.
     */
    async poll(input) {
      const cursor = Number.isSafeInteger(input?.cursor) && input.cursor >= 0 ? input.cursor : null;
      if (cursor === null) {
        // The returned cursor marks the log position before the snapshot read, so
        // events pushed while it resolves are delivered by the next poll instead
        // of being lost behind the new cursor.
        const opened = seq;
        const status = await service.status();
        return { ok: true, cursor: opened, reset: true, events: [{ seq: opened, event: 'status', data: status }] };
      }
      // A cursor behind the retained window means the client missed events that
      // were already evicted; it gets the retained log and a full refresh.
      const oldest = log.length === 0 ? seq + 1 : log[0].seq;
      const reset = cursor < oldest - 1;
      const events = reset ? log.slice() : log.filter((entry) => entry.seq > cursor);
      return { ok: true, cursor: seq, reset, events };
    },
  };
}

export const inject = ['connection', 'pluginManager', 'settings', 'credentials', 'storageDomain', 'profileContext'];

export async function apply(ctx, config = {}) {
  const store = await new ConnectionStore(ctx.storageDomain).open();
  let autoSync = null;
  const service = new SshRemoteService({
    store,
    localVersion: () => dshVersion(ctx),
    localGuest: () => readLocalGuestPackage(),
    localBundles: () => ctx.pluginManager.listBundles(),
    localHome: () => ctx.profileContext?.home ?? (process.env.DSH_HOME ?? null),
    localReturnUrl: ctx.get('webApp')?.getAdvertisedUrl() ?? 'http://127.0.0.1:54542',
    settings: ctx.settings,
    credentials: ctx.credentials,
    // Read lazily: the config editor may load after this plugin does.
    configEditor: () => ctx.get?.('configEditor') ?? null,
    syncPolicy: (hostId, profileId) => autoSync?.store?.snapshot?.().targets?.[`${hostId}:${profileId}`] ?? null,
    recordSyncState: async (hostId, profileId, update) => {
      if (!autoSync) return;
      const key = `${hostId}:${profileId}`;
      const current = autoSync.store.snapshot().targets[key];
      if (current) await autoSync.store.setTarget(key, { ...current, ...update });
    },
    ...config.service,
  });
  const events = createEventChannel(service);
  ctx.effect(() => () => events.dispose(), 'ssh-remote: event channel');
  const syncHome = ctx.profileContext?.home ?? (typeof ctx.get === 'function' ? ctx.get('profileContext')?.home : null);
  autoSync = typeof syncHome === 'string' && path.isAbsolute(syncHome)
    ? createAutoSyncCoordinator({
      service, home: syncHome, credentials: ctx.credentials,
      settings: ctx.settings,
      configEditor: () => ctx.get?.('configEditor') ?? null,
    })
    : null;
  if (autoSync) {
    ctx.effect(() => () => autoSync.dispose(), 'ssh-remote: Desktop auto sync');
    const wakeAutoSync = () => autoSync.markDirty();
    service.on('connection', wakeAutoSync);
    service.on('channelClose', wakeAutoSync);
    ctx.effect(() => () => { service.off('connection', wakeAutoSync); service.off('channelClose', wakeAutoSync); }, 'ssh-remote: auto sync wakeups');
    autoSync.start();
  }
  // SSH dials, remote exec round trips and a full sync can run for minutes.
  // They are jobs: the route answers 202 + { ok: true, job: { id } } at once
  // and the work keeps running here, so DSH Desktop's ten-second drain of
  // in-flight /api requests before an update never waits on one.
  const jobs = createJobStore({
    codeOf: jobCode,
  });

  function route(path, methods, handler, { job = false } = {}) {
    ctx.effect(() => ctx.connection.fetch.register({
      path,
      methods,
      requestBody: 'buffered',
      async fetch(request) {
        const startedAt = Date.now();
        let input;
        try {
          input = await body(request);
          const context = routeContext(input);
          if (job) {
            const kind = 'ssh-remote: ' + path;
            const id = jobs.start(kind, async (signal, progress) => {
              const jobStartedAt = Date.now();
              try {
                const result = await handler(input, signal, request, progress);
                log.info('job completed', {
                  event: 'job.completed', method: 'JOB', path, jobKind: kind, jobId: id,
                  durationMs: Date.now() - jobStartedAt, ...context,
                });
                return result;
              } catch (cause) {
                log.error(safeMessage(cause), {
                  event: 'job.failed', method: 'JOB', path, jobKind: kind, jobId: id,
                  code: jobCode(cause), error: cause, durationMs: Date.now() - jobStartedAt, ...context,
                });
                throw cause;
              }
            });
            log.info('job accepted', {
              event: 'job.accepted', method: 'JOB', path, jobKind: kind, jobId: id,
              durationMs: Date.now() - startedAt, ...context,
            });
            return Response.json({ ok: true, job: { id } }, { status: 202, headers: JSON_HEADERS });
          }
          const result = await handler(input, request.signal, request);
          if (!POLL_ROUTES.has(path)) {
            log.debug('route completed', {
              event: 'http.route.completed', method: request.method, path, status: 200,
              durationMs: Date.now() - startedAt, ...context,
            });
          }
          return json(result);
        } catch (cause) {
          await recordRouteFailure(request, cause);
          return errorResponse(cause);
        }
      },
    }), `ssh-remote: ${path}`);
  }

  route('/api/ssh-remote/status', ['GET'], () => service.status());
  route('/api/ssh-remote/events', ['POST'], (input) => events.poll(input));
  route('/api/ssh-remote/job/get', ['POST'], (input) => {
    const job = jobs.get(input.id);
    if (!job) throw new SshRemoteError('REMOTE_JOB_NOT_FOUND', 'The job is no longer available.');
    return { ok: true, job };
  });
  route('/api/ssh-remote/job/cancel', ['POST'], (input) => {
    if (typeof input.id !== 'string' || !input.id) throw new SshRemoteError('INVALID_REQUEST', 'A job id is required.');
    return { ok: true, cancelled: jobs.cancel(input.id) };
  });
  route('/api/ssh-remote/ssh-hosts', ['GET', 'POST'], (input, signal, request) => {
    const query = request.method === 'GET' ? new URL(request.url).searchParams.get('query') ?? '' : input.query ?? '';
    return service.sshHosts({ query });
  });
  route('/api/ssh-remote/hosts', ['POST'], (input) => {
    if (input.action === 'remove' || input.op === 'remove') return service.remove(hostId(input));
    if (input.action !== undefined && input.action !== 'upsert') throw new SshRemoteError('INVALID_REQUEST', 'hosts action must be upsert or remove.');
    const value = input.host ?? input;
    if (value.hostId !== undefined && value.id === undefined) value.id = value.hostId;
    return service.upsert(value);
  });
  route('/api/ssh-remote/connect', ['POST'], (input) => service.connect(hostId(input)), { job: true });
  route('/api/ssh-remote/disconnect', ['POST'], (input) => service.disconnect(hostId(input)));
  route('/api/ssh-remote/stop', ['POST'], (input) => service.stop(hostId(input), { instanceId: input.instanceId }), { job: true });
  route('/api/ssh-remote/web/list', ['POST'], async (input) => {
    const listed = await service.webList(hostId(input));
    return {
      ok: true,
      profiles: listed.profiles,
      hosts: listed.hosts,
      profilesSource: listed.profilesSource,
      connected: listed.connected,
    };
  }, { job: true });
  route('/api/ssh-remote/web/open', ['POST'], async (input, signal, request, progress) => {
    const host = await service.webOpen(hostId(input), {
      profileId: profileId(input),
      profileName: typeof input.profileName === 'string' ? input.profileName.slice(0, 256) : undefined,
      signal,
      onProgress: progress,
    });
    return { ok: true, instanceId: host.instanceId, url: host.url, profileId: host.profileId };
  }, { job: true });
  // Hosts on the remote machine that this manager did not start. Read-only:
  // the card's authenticated URL is only handed out by the attach route.
  route('/api/ssh-remote/web/discovered', ['POST'], (input, signal) => service.discoveredHosts(hostId(input), { signal }), { job: true });
  // The four routes below run multi-step remote changes as jobs. The job owns
  // the operation's signal, so a closed panel cannot abort a change halfway
  // through; a second operation on the same host answers HOST_BUSY.
  route('/api/ssh-remote/web/discovered/stop', ['POST'], (input) => service.stopDiscovered(hostId(input), {
    instanceId: typeof input.instanceId === 'string' ? input.instanceId : '',
  }), { job: true });
  route('/api/ssh-remote/cleanup-runtime', ['POST'], (input) => service.cleanupRemoteRuntime(hostId(input)), { job: true });
  route('/api/ssh-remote/web/discovered/sync', ['POST'], (input) => service.syncDiscovered(hostId(input), {
    instanceId: typeof input.instanceId === 'string' ? input.instanceId : '',
  }), { job: true });
  route('/api/ssh-remote/web/discovered/restart', ['POST'], (input) => service.restartDiscovered(hostId(input), {
    instanceId: typeof input.instanceId === 'string' ? input.instanceId : '',
  }), { job: true });
  route('/api/ssh-remote/web/discovered/attach', ['POST'], (input, signal, request, progress) => service.attachDiscovered(hostId(input), {
    instanceId: typeof input.instanceId === 'string' ? input.instanceId : '',
    signal,
    onProgress: progress,
  }), { job: true });
  route('/api/ssh-remote/web/attach', ['POST'], async (input) => {
    const host = await service.webAttach(hostId(input), { instanceId: instanceId(input) });
    return { ok: true, instanceId: host.instanceId, url: host.url, profileId: host.profileId };
  }, { job: true });
  route('/api/ssh-remote/web/stop', ['POST'], async (input) => {
    const stopped = await service.webStop(hostId(input), { instanceId: instanceId(input) });
    return { ok: true, instanceId: stopped.instanceId, profileId: stopped.profileId };
  }, { job: true });
  route('/api/ssh-remote/autoconnect', ['POST'], async (input) => {
    const id = hostId(input);
    if (typeof input.autoConnect !== 'boolean') throw new SshRemoteError('INVALID_REQUEST', 'autoConnect must be boolean.');
    const result = await service.upsert({ id, autoConnect: input.autoConnect });
    return { ok: true, host: result.host };
  });
  route('/api/ssh-remote/interaction', ['POST'], (input) => {
    if (typeof input.requestId !== 'string' || !input.requestId) throw new SshRemoteError('INVALID_REQUEST', 'requestId is required.');
    const handled = input.cancel === true
      ? service.interactions.cancel(input.requestId)
      : service.interactions.answer(input.requestId, input);
    if (!handled) throw new SshRemoteError('INTERACTION_NOT_FOUND', 'The interaction is no longer active.');
    return { ok: true, handled: true };
  });
  route('/api/ssh-remote/ports', ['POST'], async (input) => {
    const id = hostId(input);
    let result = null;
    if (input.action === 'add') result = await service.addPort(id, input.forward ?? input);
    else if (input.action === 'remove') result = await service.removePort(id, input.forwardId ?? input.forward?.id ?? input.id);
    else if (input.action !== undefined && input.action !== 'list') throw new SshRemoteError('INVALID_REQUEST', 'ports action must be add, remove, or list.');
    return { ok: true, result, forwards: service.listPorts(id) };
  });
  const syncState = async () => autoSync
    ? autoSync.stateForUi()
    : { ok: true, whitelist: [], locked: [], presets: [], plugins: [], targets: [] };
  route('/api/ssh-remote/sync/state', ['GET', 'POST'], async () => syncState());
  route('/api/ssh-remote/sync/whitelist', ['POST'], async (input) => {
    if (typeof input?.name !== 'string' || typeof input?.checked !== 'boolean') throw new SshRemoteError('INVALID_REQUEST', 'name and checked are required.');
    if (!autoSync) throw new SshRemoteError('INVALID_REQUEST', 'Desktop sync is unavailable on this Host.');
    await autoSync.setWhitelisted(input.name, input.checked);
    return syncState();
  });
  route('/api/ssh-remote/sync/retry', ['POST'], async (input) => {
    if (autoSync) await autoSync.retry(typeof input?.hostId === 'string' ? input.hostId : null);
    return syncState();
  });

  // Hot reload replaces this plugin without restarting the app: the storage
  // domain must be closed here or the next instance cannot open it.
  ctx.effect(() => async () => {
    try {
      if (autoSync) await autoSync.dispose();
      jobs.dispose();
      await service.close();
      await store.close();
      log.info('ssh-remote disposed', { event: 'plugin.disposed' });
    } catch (cause) {
      log.error('ssh-remote disposal failed', { event: 'plugin.dispose.failed', error: cause });
      throw cause;
    }
  });
}
