import assert from 'node:assert/strict';
import test from 'node:test';

import { apply, inject } from '../../../packages/shell/src/host/ssh-remote/index.js';
import { memoryStorage } from '../../p1/service/helpers.mjs';

async function routesFixture(t) {
  const routes = new Map();
  const disposers = [];
  const ctx = {
    connection: { fetch: { register(route) { routes.set(route.path, route); return () => {}; } } },
    pluginManager: { async listBundles() { return [{ name: '@deepseek-ai/dsh-web-app', version: '1.0.0' }]; } },
    settings: { describe: () => [] },
    credentials: { async resolve() { throw new Error('not expected'); } },
    storageDomain: memoryStorage(),
    get() { return { getAdvertisedUrl: () => 'http://127.0.0.1:54542/?tkn=local-secret' }; },
    effect(callback) { disposers.push(callback()); },
  };
  await apply(ctx);
  t.after(async () => { for (const dispose of disposers.reverse()) await dispose?.(); });
  return { routes };
}

function route(routes, path, value) {
  return routes.get(path).fetch(new Request(`http://localhost${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(value ?? {}),
  }));
}

/** Reads a submitted job back through job/get until it settles. */
async function settleJob(routes, id) {
  const deadline = Date.now() + 5_000;
  for (;;) {
    const state = await (await route(routes, '/api/ssh-remote/job/get', { id })).json();
    if (state?.ok === true && state.job?.phase !== 'running') return state.job;
    if (Date.now() > deadline) throw new Error(`job ${id} did not settle`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function host(routes) {
  const created = await (await route(routes, '/api/ssh-remote/hosts', {
    hostAlias: 'p0-test', syncPolicy: { appearance: false },
  })).json();
  return created.host;
}

test('web routes exist with the agreed paths and reject bad input safely', async (t) => {
  const { routes } = await routesFixture(t);
  assert.ok(inject.includes('storageDomain'));
  for (const path of ['/api/ssh-remote/web/list', '/api/ssh-remote/web/open', '/api/ssh-remote/web/attach', '/api/ssh-remote/web/stop', '/api/ssh-remote/web/discovered', '/api/ssh-remote/web/discovered/attach', '/api/ssh-remote/web/discovered/stop', '/api/ssh-remote/web/discovered/restart', '/api/ssh-remote/web/discovered/sync', '/api/ssh-remote/cleanup-runtime', '/api/ssh-remote/autoconnect', '/api/ssh-remote/job/get', '/api/ssh-remote/job/cancel']) {
    assert.equal(typeof routes.get(path)?.fetch, 'function', path);
  }
  const saved = await host(routes);

  // Long routes answer 202 + a job id at once; the structured failure
  // surfaces through job/get.
  const missingHost = await route(routes, '/api/ssh-remote/web/list', { hostId: 'missing' });
  assert.equal(missingHost.status, 202);
  const missingJob = await missingHost.json();
  assert.equal(typeof missingJob.job?.id, 'string');
  const missing = await settleJob(routes, missingJob.job.id);
  assert.equal(missing.phase, 'failed');
  assert.equal(missing.error.code, 'HOST_NOT_FOUND');

  // Without a real SSH transport the open fails inside its job.
  const unreachable = await route(routes, '/api/ssh-remote/web/open', { hostId: saved.id });
  assert.equal(unreachable.status, 202);
  const unreachableJob = await settleJob(routes, (await unreachable.json()).job.id);
  assert.equal(unreachableJob.phase, 'failed');
  assert.equal(typeof unreachableJob.error.code, 'string');

  const badAttach = await route(routes, '/api/ssh-remote/web/attach', { hostId: saved.id });
  const attachJob = await settleJob(routes, (await badAttach.json()).job.id);
  assert.equal(attachJob.phase, 'failed');
  assert.equal(attachJob.error.code, 'INVALID_REQUEST');

  const badStop = await route(routes, '/api/ssh-remote/web/stop', { hostId: saved.id });
  const stopJob = await settleJob(routes, (await badStop.json()).job.id);
  assert.equal(stopJob.phase, 'failed');
  assert.equal(stopJob.error.code, 'INVALID_REQUEST');

  const badProfile = await route(routes, '/api/ssh-remote/web/open', { hostId: saved.id, profileId: '../../etc' });
  const profileJob = await settleJob(routes, (await badProfile.json()).job.id);
  assert.equal(profileJob.phase, 'failed');
  assert.equal(profileJob.error.code, 'INVALID_REQUEST');

  const badAuto = await route(routes, '/api/ssh-remote/autoconnect', { hostId: saved.id, autoConnect: 'yes' });
  assert.equal(badAuto.status, 400);
  assert.equal((await badAuto.json()).error.code, 'INVALID_REQUEST');
});

test('auto-connect defaults on and the toggle still decides', async (t) => {
  const { routes } = await routesFixture(t);
  const saved = await host(routes);
  assert.equal(saved.autoConnect, true);
  const on = await (await route(routes, '/api/ssh-remote/autoconnect', { hostId: saved.id, autoConnect: true })).json();
  assert.equal(on.host.autoConnect, true);
  const off = await (await route(routes, '/api/ssh-remote/autoconnect', { hostId: saved.id, autoConnect: false })).json();
  assert.equal(off.host.autoConnect, false);
});

test('web/list returns only safe host fields and never the authenticated URL', async (t) => {
  const { routes } = await routesFixture(t);
  const saved = await host(routes);
  const submitted = await route(routes, '/api/ssh-remote/web/list', { hostId: saved.id });
  assert.equal(submitted.status, 202);
  const job = await settleJob(routes, (await submitted.json()).job.id);
  assert.equal(job.phase, 'done');
  const value = job.result;
  assert.equal(value.ok, true);
  assert.deepEqual(value.profiles, [{ id: 'web', web: true }]);
  assert.deepEqual(value.hosts, []);
  const text = JSON.stringify(value);
  assert.equal(text.includes('tkn='), false);
  assert.equal(text.includes('local-secret'), false);
  assert.equal(text.includes('browserUrl'), false);
});
