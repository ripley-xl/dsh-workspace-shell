import assert from 'node:assert/strict';
import test from 'node:test';

import { apply, inject } from '../../../packages/shell/src/host/ssh-remote/index.js';
import { memoryStorage } from './helpers.mjs';

async function routeFixture(t) {
  const routes = new Map();
  const disposers = [];
  const ctx = {
    connection: { fetch: { register(route) { routes.set(route.path, route); return () => {}; } } },
    pluginManager: { async listBundles() { return [{ name: '@deepseek-ai/dsh-web-app', version: '1.0.0' }]; } },
    settings: { describe: () => [{ ns: 'ui-theme', value: { preference: 'dark' } }] },
    credentials: { async resolve() { throw new Error('not expected'); } },
    storageDomain: memoryStorage(),
    get() { return { getAdvertisedUrl: () => 'http://127.0.0.1:54542/?tkn=local-secret' }; },
    effect(callback) { disposers.push(callback()); },
  };
  await apply(ctx);
  t.after(async () => {
    for (const dispose of disposers.reverse()) await dispose?.();
  });
  return { routes, ctx };
}

function post(route, value, raw) {
  return route.fetch(new Request(`http://localhost${route.path}`, {
    method: 'POST',
    body: raw ?? JSON.stringify(value),
  }));
}

/** Reads a submitted job back through job/get until it settles. */
async function settleJob(routes, id) {
  const deadline = Date.now() + 5_000;
  for (;;) {
    const state = await (await post(routes.get('/api/ssh-remote/job/get'), { id })).json();
    if (state?.ok === true && state.job?.phase !== 'running') return state.job;
    if (Date.now() > deadline) throw new Error(`job ${id} did not settle`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('manager routes upsert and remove hosts with structured errors', async (t) => {
  const { routes } = await routeFixture(t);
  assert.ok(inject.includes('storageDomain'));
  const createdResponse = await post(routes.get('/api/ssh-remote/hosts'), {
    action: 'upsert', host: { hostAlias: 'p0-test', syncPolicy: { appearance: false } },
  });
  const created = await createdResponse.json();
  assert.equal(createdResponse.status, 200);
  assert.equal(created.host.hostAlias, 'p0-test');
  const status = await (await routes.get('/api/ssh-remote/status').fetch(new Request('http://localhost/api/ssh-remote/status'))).json();
  assert.equal(status.connections.length, 1);
  assert.equal(status.dshVersion, '1.0.0');
  assert.equal(JSON.stringify(status).includes('local-secret'), false);
  // Connect is a long operation: it answers 202 + a job id, and the structured
  // HOST_NOT_FOUND failure surfaces through job/get.
  const missing = await post(routes.get('/api/ssh-remote/connect'), { hostId: 'missing' });
  assert.equal(missing.status, 202);
  const missingJob = await missing.json();
  assert.equal(typeof missingJob.job?.id, 'string');
  const settled = await settleJob(routes, missingJob.job.id);
  assert.equal(settled.phase, 'failed');
  assert.equal(settled.error.code, 'HOST_NOT_FOUND');
  const removed = await post(routes.get('/api/ssh-remote/hosts'), { action: 'remove', hostId: created.host.id });
  assert.equal((await removed.json()).removed, true);
});

test('manager routes reject oversized bodies before changing stored hosts', async (t) => {
  const { routes } = await routeFixture(t);
  const response = await post(routes.get('/api/ssh-remote/hosts'), null, `{"hostAlias":"${'x'.repeat(129 * 1024)}"}`);
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error.code, 'INVALID_REQUEST');
  const status = await (await routes.get('/api/ssh-remote/status').fetch(new Request('http://localhost/api/ssh-remote/status'))).json();
  assert.equal(status.connections.length, 0);
});

test('event channel answers a cursor read without holding the request open', async (t) => {
  const { routes } = await routeFixture(t);
  // No stream: DSH Desktop drains in-flight /api requests before an update, so
  // the channel is a buffered read that returns at once.
  const opening = await post(routes.get('/api/ssh-remote/events'), {});
  assert.match(opening.headers.get('content-type'), /application\/json/u);
  const opened = await opening.json();
  assert.equal(opened.ok, true);
  assert.equal(opened.reset, true);
  assert.equal(opened.events[0].event, 'status');
  assert.equal(typeof opened.events[0].data.dshVersion, 'string');
  assert.deepEqual(opened.events[0].data.browserUrl, undefined);
  assert.equal(JSON.stringify(opened).includes('local-secret'), false);

  const idle = await (await post(routes.get('/api/ssh-remote/events'), { cursor: opened.cursor })).json();
  assert.equal(idle.ok, true);
  assert.equal(idle.reset, false);
  assert.deepEqual(idle.events, []);
  assert.equal(idle.cursor, opened.cursor);
});

test('P2 routes expose ports and structured interaction failures', async (t) => {
  const { routes } = await routeFixture(t);
  const created = await (await post(routes.get('/api/ssh-remote/hosts'), {
    action: 'upsert', host: { hostAlias: 'p2-routes', syncPolicy: { appearance: false } },
  })).json();
  const hostId = created.host.id;

  const listed = await (await post(routes.get('/api/ssh-remote/ports'), { hostId, action: 'list' })).json();
  assert.deepEqual(listed.forwards, []);
  const unavailable = await post(routes.get('/api/ssh-remote/ports'), {
    hostId, action: 'add', forward: { remotePort: 8080, localPort: 0 },
  });
  assert.equal(unavailable.status, 409);
  assert.equal((await unavailable.json()).error.code, 'HOST_NOT_CONNECTED');

  const stale = await post(routes.get('/api/ssh-remote/interaction'), { requestId: 'stale', value: 'secret' });
  assert.equal((await stale.json()).error.code, 'INTERACTION_NOT_FOUND');
});
