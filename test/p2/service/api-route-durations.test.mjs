// Every route registered through ctx.connection.fetch.register must answer
// within the drain budget DSH Desktop gives itself before installing an
// update: 300 ms here, ten seconds there. Long work runs as a local job
// (202 + { ok: true, job: { id } }) and is read back through job/get.
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, chmod, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';

import { apply as applyManager } from '../../../packages/shell/src/host/ssh-remote/index.js';
import { registerShellRoutes } from '../../../packages/shell/src/host/routes.js';
import { apply as applySessionHost } from '../../../packages/guest/session-host/index.js';

const BOUND_MS = 300;
const never = () => new Promise(() => {});

/** Resolves with the response when it arrives inside the bound, else null. */
async function withinBound(promise) {
  let settled = null;
  const raced = await Promise.race([
    promise.then((response) => { settled = response; return response; }),
    new Promise((resolve) => setTimeout(() => resolve('timeout'), BOUND_MS)),
  ]);
  return raced === 'timeout' ? null : settled;
}

const post = (route, path, value) => route.fetch(new Request(`http://localhost${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value ?? {}),
}));

/** Reads a submitted job back through its package's job/get until it settles. */
async function settleJob(route, id, deadlineMs = 5_000) {
  const deadline = Date.now() + deadlineMs;
  for (;;) {
    const state = await (await post(route, route.path, { id })).json();
    if (state?.ok === true && state.result && state.result.phase !== 'running') return state.result;
    if (state?.ok === true && state.job && state.job.phase !== 'running') return state.job;
    if (Date.now() > deadline) throw new Error(`job ${id} did not settle`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function timedSubmit(route, path, value) {
  const started = Date.now();
  const response = await withinBound(post(route, path, value));
  assert.ok(response, `${path} answered within ${BOUND_MS}ms`);
  const body = await response.json();
  return { ms: Date.now() - started, status: response.status, body };
}

// ------------------------------------------------------------------ manager

async function managerFixture(t, { hang = true } = {}) {
  const routes = new Map();
  const disposers = [];
  const tables = new Map();
  const storage = {
    async open() {
      if (!tables.has('connections')) tables.set('connections', new Map());
      const records = tables.get('connections');
      return { table: () => ({
        get size() { return records.size; },
        get: (key) => records.get(key),
        entries() { return records.entries(); },
        async put(key, value) { records.set(key, value); },
        async delete(key) { return records.delete(key); },
        async update(key, mutate) { records.set(key, mutate(records.get(key))); },
      }), async close() {} };
    },
  };
  const ctx = {
    connection: { fetch: { register(route) { routes.set(route.path, route); return () => {}; } } },
    pluginManager: { async listBundles() { return [{ name: '@deepseek-ai/dsh-web-app', version: '1.0.0' }]; } },
    settings: { describe: () => [] },
    credentials: { async resolve() { throw new Error('none'); } },
    storageDomain: storage,
    get() { return { getAdvertisedUrl: () => 'http://127.0.0.1:54542/?tkn=local' }; },
    effect(callback) { disposers.push(callback()); },
  };
  const channel = hang
    ? { closed: false, config: { alias: 'probe-host' }, exec: never, upload: never, once() {}, on() {}, off() {}, close: async () => {} }
    : { closed: false, config: { alias: 'probe-host' }, async exec() { return { code: 0, stdout: '', stderr: '' }; }, async upload() {}, once() {}, on() {}, off() {}, close: async () => {} };
  await applyManager(ctx, { service: { openGuestChannel: async () => ({ channel, controller: null }) } });
  t.after(async () => { for (const dispose of disposers.reverse()) await dispose?.(); });
  const send = (p, value) => post(routes.get('/api/ssh-remote' + p), p, value);
  const id = (await (await send('/hosts', { hostAlias: 'probe-host' })).json()).host.id;
  return { routes, send, id };
}

test('manager routes answer within the bound; long ones become jobs', async (t) => {
  const { routes, send, id } = await managerFixture(t);
  const instanceId = 'a'.repeat(32);

  for (const [p, value] of [
    ['/status', {}], ['/ssh-hosts', {}], ['/hosts', {}], ['/ports', { hostId: id, action: 'list' }],
    ['/interaction', { requestId: 'x', value: 'y' }], ['/autoconnect', { hostId: id, autoConnect: false }],
    ['/disconnect', { hostId: id }], ['/job/get', { id: 'missing' }], ['/job/cancel', { id: 'missing' }],
  ]) {
    const { ms, status, body } = await timedSubmit(routes.get('/api/ssh-remote' + p), p, value);
    assert.ok(ms < BOUND_MS, `${p} took ${ms}ms`);
    assert.notEqual(status, 202, `${p} stays a direct route`);
    assert.equal(typeof body.ok, 'boolean', `${p} answers with its direct contract`);
  }
  // The event channel is a cursor read, never a stream that stays open.
  const events = await timedSubmit(routes.get('/api/ssh-remote/events'), '/api/ssh-remote/events', {});
  assert.ok(events.ms < BOUND_MS, `events took ${events.ms}ms`);
  assert.notEqual(events.status, 202, 'events stays a direct route');
  assert.equal(events.body.ok, true);
  assert.equal(Array.isArray(events.body.events), true);

  for (const [p, value] of [
    ['/connect', { hostId: id }], ['/stop', { hostId: id, instanceId: 'x' }],
    ['/web/list', { hostId: id }], ['/web/open', { hostId: id, profileId: 'web' }],
    ['/web/attach', { hostId: id, instanceId: 'x' }], ['/web/stop', { hostId: id, instanceId: 'x' }],
    ['/web/discovered', { hostId: id }], ['/web/discovered/attach', { hostId: id, instanceId }],
    ['/web/discovered/stop', { hostId: id, instanceId }], ['/web/discovered/restart', { hostId: id, instanceId }],
    ['/web/discovered/sync', { hostId: id, instanceId }], ['/cleanup-runtime', { hostId: id }],
  ]) {
    const { ms, status, body } = await timedSubmit(routes.get('/api/ssh-remote' + p), p, value);
    assert.ok(ms < BOUND_MS, `${p} took ${ms}ms`);
    assert.equal(status, 202, `${p} submits as a job`);
    assert.equal(body.ok, true);
    assert.equal(typeof body.job?.id, 'string', `${p} returns a job id`);
    // The job keeps running after the request: the store knows it.
    const state = await (await post(routes.get('/api/ssh-remote/job/get'), '/api/ssh-remote/job/get', { id: body.job.id })).json();
    assert.equal(state.ok, true);
    assert.ok(['running', 'done', 'failed'].includes(state.job.phase), `${p} is tracked as a job`);
    if (p === '/web/list') assert.equal(state.job.phase, 'running', 'the hanging list keeps running after the request returned');
  }
});

test('manager jobs report their outcome and their structured failures', async (t) => {
  const hanging = await managerFixture(t);
  const missing = await hanging.send('/web/list', { hostId: 'missing' });
  const missingJob = (await missing.json()).job.id;
  const failed = await settleJob(hanging.routes.get('/api/ssh-remote/job/get'), missingJob);
  assert.equal(failed.phase, 'failed');
  assert.equal(failed.error.code, 'HOST_NOT_FOUND');

  const working = await managerFixture(t, { hang: false });
  const submitted = await working.send('/web/list', { hostId: working.id });
  const done = await settleJob(working.routes.get('/api/ssh-remote/job/get'), (await submitted.json()).job.id);
  assert.equal(done.phase, 'done');
  assert.equal(done.result.ok, true);
  assert.equal(JSON.stringify(done.result).includes('local-secret'), false, 'the result keeps the safe-field contract');
});

// --------------------------------------------------------------------- shell

test('shell routes answer within the bound; long ones become jobs', async (t) => {
  const routes = new Map();
  const ctx = { connection: { fetch: { register(route) { routes.set(route.path, route); return () => {}; } } } };
  const service = {
    catalog: async () => ({ profiles: [], runtimes: [{ id: 'r', kind: 'tui', canStop: true, phase: 'running' }] }),
    attachWeb: async () => ({ url: 'http://127.0.0.1:1/' }),
    attachDiscovered: async () => ({ url: 'http://127.0.0.1:1/' }),
    readTerminal: async () => ({ chunks: [] }),
    writeTerminal: async () => ({}),
    resizeTerminal: async () => ({}),
    openWeb: never, openTui: never, stop: never, upgrade: never,
  };
  const dispose = registerShellRoutes(ctx, service, { preferences: null });
  t.after(async () => { await dispose(); });

  for (const [p, value] of [
    ['/catalog', { ownerId: 'probe' }], ['/web/attach', { runtimeId: 'r', ownerId: 'probe' }],
    ['/web/attach-discovered', { instanceId: 'a'.repeat(32), ownerId: 'probe' }],
    ['/terminal/read', { runtimeId: 'r', ownerId: 'probe' }], ['/terminal/write', { runtimeId: 'r', ownerId: 'probe', data: 'x' }],
    ['/terminal/resize', { runtimeId: 'r', ownerId: 'probe', cols: 80, rows: 24 }],
    ['/tab-order/get', {}], ['/tab-order/set', { order: [] }], ['/tab-appearance/get', {}],
    ['/job/get', { id: 'missing' }], ['/job/cancel', { id: 'missing' }],
  ]) {
    const { ms, status, body } = await timedSubmit(routes.get('/api/workspace-shell' + p), p, value);
    assert.ok(ms < BOUND_MS, `${p} took ${ms}ms`);
    assert.notEqual(status, 202, `${p} stays a direct route`);
    assert.equal(typeof body.ok, 'boolean', `${p} answers with its direct contract`);
  }

  for (const [p, value] of [
    ['/web/open', { profileId: 'web', ownerId: 'probe' }],
    ['/tui/open', { profileId: 'web', ownerId: 'probe' }],
    ['/runtime/stop', { runtimeId: 'r', ownerId: 'probe' }],
    ['/hosts/upgrade', { runtimeId: 'r', ownerId: 'probe', profileId: 'web' }],
    ['/runtime/close-owner', { ownerId: 'probe', runtimeIds: ['r'] }],
  ]) {
    const { ms, status, body } = await timedSubmit(routes.get('/api/workspace-shell' + p), p, value);
    assert.ok(ms < BOUND_MS, `${p} took ${ms}ms`);
    assert.equal(status, 202, `${p} submits as a job`);
    assert.equal(body.ok, true);
    assert.equal(typeof body.job?.id, 'string', `${p} returns a job id`);
    const state = await (await post(routes.get('/api/workspace-shell/job/get'), '/api/workspace-shell/job/get', { id: body.job.id })).json();
    assert.equal(state.ok, true);
    assert.equal(state.result.phase, 'running', `${p} continues in the background`);
  }

  const terminal = routes.get('/api/workspace-shell/terminal').fetch(new Request('http://localhost/api/workspace-shell/terminal'));
  assert.ok(await withinBound(terminal), 'the terminal page answers immediately');
  await terminal.then((response) => response.body.cancel());
});

test('shell jobs report their outcome and their structured failures', async (t) => {
  const routes = new Map();
  const ctx = { connection: { fetch: { register(route) { routes.set(route.path, route); return () => {}; } } } };
  const failure = Object.assign(new Error('nope'), { code: 'PROFILE_NOT_FOUND', safe: true });
  const service = {
    openWeb: async () => { throw failure; },
    openTui: async () => ({ runtimeId: 'fresh', profileId: 'web' }),
  };
  const dispose = registerShellRoutes(ctx, service, { preferences: null });
  t.after(async () => { await dispose(); });
  const send = (p, value) => post(routes.get('/api/workspace-shell' + p), p, value);

  const bad = await send('/web/open', { profileId: 'web', ownerId: 'probe' });
  assert.equal(bad.status, 202);
  const failed = await settleJob(routes.get('/api/workspace-shell/job/get'), (await bad.json()).job.id);
  assert.equal(failed.phase, 'failed');
  assert.equal(failed.error.code, 'PROFILE_NOT_FOUND');

  const good = await send('/tui/open', { profileId: 'web', ownerId: 'probe' });
  const done = await settleJob(routes.get('/api/workspace-shell/job/get'), (await good.json()).job.id);
  assert.equal(done.phase, 'done');
  assert.deepEqual(done.result, { runtimeId: 'fresh', profileId: 'web' });
});

// ------------------------------------------------------------- session hosts

async function sessionFixture(t, { stall = true } = {}) {
  // stall: 'server' makes a peer socket that never answers (for durations);
  // 'file' plants a plain file where a peer socket would be, so exchanges
  // fail instantly with the structured safety error; false leaves the
  // directory empty so lookups settle on their own.
  const home = await mkdtemp(path.join(os.tmpdir(), 'job-test-home-'));
  await mkdir(path.join(home, 'sessions'));
  const routes = new Map();
  const disposers = [];
  const ctx = {
    connection: { fetch: { register(route) { routes.set(route.path, route); return () => {}; } } },
    profileContext: { home, name: 'probe', dir: home, cwd: home },
    loader: { entries: () => [{ options: { name: '@deepseek-ai/dsh-session-persistence-jsonl' }, context: { get: () => ({ identity: 'probe' }) }, fiber: { config: { root: path.join(home, 'sessions') } } }] },
    sessionPersistence: { identity: 'probe' },
    agents: { get: () => null },
    get() { return null; },
    on() { return () => {}; },
    provide() {},
    effect(callback) { disposers.push(callback()); },
  };
  await applySessionHost(ctx);
  const scope = createHash('sha256').update(home).digest('hex').slice(0, 16);
  const directory = `/tmp/dsh-workspace-${process.getuid()}-${scope}`;
  let stallSockets = [];
  let stallServer = null;
  if (stall === true) {
    await mkdir(directory, { recursive: true });
    stallServer = net.createServer((socket) => { stallSockets.push(socket); });
    const stallPath = path.join(directory, 'f'.repeat(32) + '.sock');
    await new Promise((resolve) => stallServer.listen(stallPath, async () => { await chmod(stallPath, 0o600); resolve(); }));
  } else if (stall === 'file') {
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, 'f'.repeat(32) + '.sock'), 'not a socket', { mode: 0o600 });
  }
  t.after(async () => {
    for (const socket of stallSockets) socket.destroy();
    if (stallServer) await new Promise((resolve) => stallServer.close(resolve));
    for (const dispose of disposers.reverse()) await dispose?.();
  });
  const send = (p, value) => post(routes.get('/api/workspace-session-hosts' + p), p, value);
  return { routes, send };
}

test('session-host routes answer within the bound; long ones become jobs', async (t) => {
  const viewId = 'a'.repeat(32), windowId = 'b'.repeat(32);
  const { routes, send } = await sessionFixture(t);
  for (const [p, value] of [
    ['/turn-end', { sessionId: 's1' }],
    ['/view/update', { viewId, windowId, tabId: 'local', sessionId: null, active: true }],
    ['/view/ack', { viewId, requestId: 'c'.repeat(32), sessionId: 's1', ok: true }],
    ['/view/remove', { viewId }],
    ['/job/get', { id: 'missing' }], ['/job/cancel', { id: 'missing' }],
  ]) {
    const { ms, status, body } = await timedSubmit(routes.get('/api/workspace-session-hosts' + p), p, value);
    assert.ok(ms < BOUND_MS, `${p} took ${ms}ms`);
    assert.notEqual(status, 202, `${p} stays a direct route`);
    assert.equal(typeof body.ok, 'boolean', `${p} answers with its direct contract`);
  }
  for (const [p, value] of [
    ['/status', { sessionIds: ['s1'] }],
    ['/views', { instanceId: 'f'.repeat(32), windowId }],
    ['/attach', { instanceId: 'f'.repeat(32), sessionId: 's1' }],
    ['/command', { instanceId: 'f'.repeat(32), viewId, command: { kind: 'select', sessionId: 's1' } }],
  ]) {
    const { ms, status, body } = await timedSubmit(routes.get('/api/workspace-session-hosts' + p), p, value);
    assert.ok(ms < BOUND_MS, `${p} took ${ms}ms`);
    assert.equal(status, 202, `${p} submits as a job`);
    assert.equal(body.ok, true);
    assert.equal(typeof body.job?.id, 'string', `${p} returns a job id`);
  }
});

test('session-host jobs report outcomes and keep the navigation error codes', async (t) => {
  const viewId = 'a'.repeat(32), windowId = 'b'.repeat(32);
  // With no peer to stall, status settles and returns the session states.
  const quiet = await sessionFixture(t, { stall: false });
  const submitted = await quiet.send('/status', { sessionIds: ['s1'] });
  assert.equal(submitted.status, 202);
  const done = await settleJob(quiet.routes.get('/api/workspace-session-hosts/job/get'), (await submitted.json()).job.id);
  assert.equal(done.phase, 'done');
  assert.equal(done.result.sessions.s1.state, 'unknown');

  // A command aimed at a directory entry that is not a socket fails inside
  // its job with the same structured safety code the direct request returned.
  const withPeerFile = await sessionFixture(t, { stall: 'file' });
  const missing = await withPeerFile.send('/command', { instanceId: 'f'.repeat(32), viewId, command: { kind: 'select', sessionId: 's1' } });
  const failed = await settleJob(withPeerFile.routes.get('/api/workspace-session-hosts/job/get'), (await missing.json()).job.id);
  assert.equal(failed.phase, 'failed');
  assert.equal(failed.error.code, 'SESSION_HOST_DIRECTORY_UNSAFE');
});

// ------------------------------------------------------- drain completeness

/**
 * DSH Desktop drains in-flight /api requests before an update by awaiting each
 * request through response completion. A route that answers 202 but never ends
 * its response body blocks that drain exactly like a slow handler, so every
 * registered route must also finish its body inside the bound.
 */
test('every registered route finishes its response body inside the bound', async (t) => {
  const manager = await managerFixture(t);
  const routes = new Map(manager.routes);
  const shellRoutes = new Map();
  const shellDispose = registerShellRoutes({ connection: { fetch: { register(route) { shellRoutes.set(route.path, route); return () => {}; } } } }, {
    catalog: async () => ({ profiles: [], runtimes: [] }),
    attachWeb: async () => ({ url: 'http://127.0.0.1:1/' }),
    attachDiscovered: async () => ({ url: 'http://127.0.0.1:1/' }),
    readTerminal: async () => ({ chunks: [] }),
    writeTerminal: async () => ({}),
    resizeTerminal: async () => ({}),
    openWeb: never, openTui: never, stop: never, upgrade: never,
  }, { preferences: null });
  t.after(async () => { await shellDispose(); });
  for (const [path, route] of shellRoutes) routes.set(path, route);
  const session = await sessionFixture(t, { stall: false });
  for (const [path, route] of session.routes) routes.set(path, route);

  for (const [path, route] of routes) {
    const get = Array.isArray(route.methods) ? route.methods.includes('GET') : route.methods === 'GET';
    const request = new Request(`http://localhost${path}`, get
      ? { method: 'GET' }
      : { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    const response = await withinBound(Promise.resolve().then(() => route.fetch(request)).catch(() => null));
    assert.ok(response, `${path} answered within ${BOUND_MS}ms`);
    const body = await withinBound((response.text?.() ?? Promise.resolve('')).catch(() => ''));
    assert.ok(body !== null, `${path} finished its response body within ${BOUND_MS}ms`);
    assert.notEqual(response.headers.get('content-type') ?? '', 'text/event-stream', `${path} streams a response`);
  }
});
