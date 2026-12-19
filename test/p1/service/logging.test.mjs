import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { configureLogging, resetLogging } from '../../../packages/shell/src/host/logging.js';
import { apply } from '../../../packages/shell/src/host/ssh-remote/index.js';
import { memoryStorage } from './helpers.mjs';

function readJsonLines(file) {
  return readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

async function fixture(t) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'dsh-shell-routes-log-'));
  configureLogging({ directory, level: 'debug' });
  const routes = new Map();
  const disposers = [];
  const ctx = {
    connection: { fetch: { register(route) { routes.set(route.path, route); return () => {}; } } },
    pluginManager: { async listBundles() { return [{ name: '@deepseek-ai/dsh-web-app', version: '1.0.0' }]; } },
    settings: { describe: () => [] },
    credentials: { async resolve() { throw new Error('unexpected credential resolution'); } },
    storageDomain: memoryStorage(),
    get() { return { getAdvertisedUrl: () => 'http://127.0.0.1:54542/?tkn=local-secret' }; },
    effect(callback) { disposers.push(callback()); },
  };
  await apply(ctx);
  t.after(async () => {
    for (const dispose of disposers.reverse()) await dispose?.();
    resetLogging();
    rmSync(directory, { recursive: true, force: true });
  });
  const post = (pathname, value) => routes.get(pathname).fetch(new Request(`http://localhost${pathname}`, {
    method: 'POST', body: JSON.stringify(value ?? {}),
  }));
  return { directory, routes, post };
}

async function settleJob(post, id) {
  const deadline = Date.now() + 5_000;
  for (;;) {
    const state = await (await post('/api/ssh-remote/job/get', { id })).json();
    if (state?.ok === true && state.job?.phase !== 'running') return state.job;
    if (Date.now() > deadline) throw new Error(`job ${id} did not settle`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('failed SSH Remote jobs and routes persist full error records and debug trace', async (t) => {
  const { directory, routes, post } = await fixture(t);
  const status = await (await routes.get('/api/ssh-remote/status').fetch(new Request('http://localhost/api/ssh-remote/status'))).json();
  assert.equal(status.ok, true);

  const saved = await post('/api/ssh-remote/hosts', {
    action: 'upsert', host: { hostAlias: 'logging-test', autoConnect: false, syncPolicy: { appearance: false } },
  });
  assert.equal(saved.status, 200);

  const rejected = await post('/api/ssh-remote/hosts', {
    action: 'upsert', host: { hostAlias: 'bad\nalias' },
  });
  assert.equal(rejected.status, 400);
  const invalid = await rejected.json();
  assert.equal(invalid.ok, false);

  const submitted = await post('/api/ssh-remote/connect', { hostId: 'missing-host' });
  assert.equal(submitted.status, 202);
  const { job } = await submitted.json();
  const settled = await settleJob(post, job.id);
  assert.equal(settled.phase, 'failed');
  assert.equal(settled.error.code, 'HOST_NOT_FOUND');

  const all = readJsonLines(path.join(directory, 'manager.log'));
  const levels = new Set(all.map((entry) => entry.level));
  assert.equal(levels.has('debug'), true);
  assert.equal(levels.has('info'), true);
  assert.equal(levels.has('error'), true);
  assert.ok(all.some((entry) => entry.event === 'service.created' && entry.level === 'info'));
  assert.ok(all.some((entry) => entry.event === 'http.route.completed' && entry.path === '/api/ssh-remote/hosts'));
  assert.ok(all.some((entry) => entry.event === 'job.accepted' && entry.jobId === job.id));
  assert.ok(all.some((entry) => entry.event === 'job.failed' && entry.jobId === job.id));
  assert.equal(JSON.stringify(all).includes('local-secret'), false);

  const errors = readJsonLines(path.join(directory, 'manager-errors.log'));
  const routeFailure = errors.find((entry) => entry.event === 'http.route.failed' && entry.path === '/api/ssh-remote/hosts');
  assert.ok(routeFailure);
  assert.equal(routeFailure.method, 'POST');
  assert.equal(routeFailure.code, 'INVALID_CONNECTION_RECORD');
  assert.match(routeFailure.message, /hostAlias/u);
  assert.match(routeFailure.stack, /SshRemoteError/u);
  assert.match(routeFailure.error.stack, /SshRemoteError/u);

  const jobFailure = errors.find((entry) => entry.event === 'job.failed' && entry.jobId === job.id);
  assert.ok(jobFailure);
  assert.equal(jobFailure.method, 'JOB');
  assert.equal(jobFailure.path, '/api/ssh-remote/connect');
  assert.equal(jobFailure.code, 'HOST_NOT_FOUND');
  assert.equal(jobFailure.error.code, 'HOST_NOT_FOUND');
  assert.match(jobFailure.stack, /SshRemoteError/u);
  assert.ok(typeof jobFailure.durationMs === 'number');
  assert.equal(JSON.stringify(errors).includes('local-secret'), false);
});
