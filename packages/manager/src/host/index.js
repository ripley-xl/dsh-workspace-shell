import { appendFile, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

import { ConnectionStore } from './store.js';
import { SshRemoteService } from './service.js';
import { createJobStore } from './jobs.js';
import { DEFAULT_PROFILE_ID, normalizeProfileId } from './profiles.js';
import { SshRemoteError } from './ssh/errors.js';
import { publicError, safeMessage } from './diagnostics.js';

const JSON_HEADERS = { 'cache-control': 'no-store' };
const MAX_BODY_BYTES = 128 * 1024;
const MAX_EVENT_CLIENTS = 32;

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

const ERROR_LOG = path.join(homedir(), '.dsh', 'ssh-remote', 'logs', 'manager-errors.log');
const ERROR_LOG_MAX_BYTES = 512 * 1024;

/**
 * Records every failed route call: HTTP method, path, error code, message and
 * stack. The client only maps a fixed set of codes, so a code it does not know
 * shows up as the generic "request failed" banner; both the code and the stack
 * are needed to tell which call broke.
 */
async function recordRouteFailure(request, cause) {
  // Unit tests mount the real routes; their expected failures must not land in
  // the user's diagnostics log.
  if (String(cause?.stack ?? '').includes('node:internal/test_runner')) return;
  const line = JSON.stringify({
    time: new Date().toISOString(),
    method: request.method,
    path: new URL(request.url).pathname,
    code: typeof cause?.code === 'string' ? safeMessage(cause.code).slice(0, 64) : null,
    message: safeMessage(cause).slice(0, 600),
    stack: cause instanceof Error ? String(cause.stack ?? '').slice(0, 2000) : null,
  }) + '\n';
  try {
    const info = await stat(ERROR_LOG).catch(() => null);
    if (info && info.size > ERROR_LOG_MAX_BYTES) await writeFile(ERROR_LOG, line);
    else await appendFile(ERROR_LOG, line);
  } catch {
    // Diagnostics never change the response.
  }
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

function sse(service, request, onClose) {
  let controller;
  let heartbeat;
  let closed = false;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    service.off('connection', onConnection);
    service.off('removed', onRemoved);
    service.off('operation', onOperation);
    service.interactions.off('interaction', onInteraction);
    service.interactions.off('interaction-ended', onInteractionEnded);
    request.signal.removeEventListener('abort', abort);
    onClose();
  };
  const encoder = new TextEncoder();
  const send = (event, value) => {
    if (closed || !controller || controller.desiredSize <= 0) return;
    controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(value)}\n\n`));
  };
  const onConnection = (connection) => send('connection', connection);
  const onRemoved = (value) => send('removed', value);
  const onOperation = (value) => send('operation', value);
  const onInteraction = (value) => send('interaction', value);
  const onInteractionEnded = (value) => send('interaction-ended', value);
  const abort = () => {
    cleanup();
    controller?.close();
  };
  const stream = new ReadableStream({
    start(streamController) {
      controller = streamController;
      service.on('connection', onConnection);
      service.on('removed', onRemoved);
      service.on('operation', onOperation);
      service.interactions.on('interaction', onInteraction);
      service.interactions.on('interaction-ended', onInteractionEnded);
      request.signal.addEventListener('abort', abort, { once: true });
      heartbeat = setInterval(() => send('ping', {}), 15_000);
      heartbeat.unref?.();
      void service.status().then((value) => send('status', value)).catch(() => abort());
    },
    cancel() {
      cleanup();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: {
      'cache-control': 'no-store, no-cache',
      'content-type': 'text/event-stream; charset=utf-8',
      'x-accel-buffering': 'no',
    },
  });
}

export const inject = ['connection', 'pluginManager', 'settings', 'credentials', 'storageDomain', 'profileContext'];

export async function apply(ctx, config = {}) {
  const store = await new ConnectionStore(ctx.storageDomain).open();
  const service = new SshRemoteService({
    store,
    localVersion: () => dshVersion(ctx),
    localBundles: () => ctx.pluginManager.listBundles(),
    localHome: () => ctx.profileContext?.home ?? (process.env.DSH_HOME ?? null),
    localReturnUrl: ctx.get('webApp')?.getAdvertisedUrl() ?? 'http://127.0.0.1:54542',
    settings: ctx.settings,
    credentials: ctx.credentials,
    // Read lazily: the config editor may load after this plugin does.
    configEditor: () => ctx.get?.('configEditor') ?? null,
    ...config.service,
  });
  let eventClients = 0;
  // SSH dials, remote exec round trips and a full sync can run for minutes.
  // They are jobs: the route answers 202 + { ok: true, job: { id } } at once
  // and the work keeps running here, so DSH Desktop's ten-second drain of
  // in-flight /api requests before an update never waits on one.
  const jobs = createJobStore({
    codeOf: (cause) => {
      const code = publicError(cause)?.code;
      return typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/u.test(code) ? code : 'REMOTE_OPERATION_FAILED';
    },
  });

  function route(path, methods, handler, { events = false, job = false } = {}) {
    ctx.effect(() => ctx.connection.fetch.register({
      path,
      methods,
      requestBody: 'buffered',
      async fetch(request) {
        if (events) {
          if (eventClients >= MAX_EVENT_CLIENTS) return json({ ok: false, error: { code: 'TOO_MANY_EVENTS', message: 'Too many event streams.' } }, 429);
          eventClients += 1;
          return sse(service, request, () => { eventClients -= 1; });
        }
        try {
          const input = await body(request);
          if (job) {
            const id = jobs.start('ssh-remote: ' + path, (signal) => handler(input, signal, request));
            return Response.json({ ok: true, job: { id } }, { status: 202, headers: JSON_HEADERS });
          }
          return json(await handler(input, request.signal, request));
        } catch (cause) {
          await recordRouteFailure(request, cause);
          return errorResponse(cause);
        }
      },
    }), `ssh-remote: ${path}`);
  }

  route('/api/ssh-remote/status', ['GET'], () => service.status());
  route('/api/ssh-remote/events', ['GET'], null, { events: true });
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
  route('/api/ssh-remote/web/open', ['POST'], async (input, signal) => {
    const host = await service.webOpen(hostId(input), {
      profileId: profileId(input),
      profileName: typeof input.profileName === 'string' ? input.profileName.slice(0, 256) : undefined,
      signal,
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
  route('/api/ssh-remote/web/discovered/attach', ['POST'], (input, signal) => service.attachDiscovered(hostId(input), {
    instanceId: typeof input.instanceId === 'string' ? input.instanceId : '',
    signal,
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

  // Hot reload replaces this plugin without restarting the app: the storage
  // domain must be closed here or the next instance cannot open it.
  ctx.effect(() => async () => {
    jobs.dispose();
    await service.close();
    await store.close();
  });
}
