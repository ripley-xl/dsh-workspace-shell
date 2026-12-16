import assert from 'node:assert/strict';
import test from 'node:test';

import { createJobStore } from '../../../packages/shell/src/host/ssh-remote/jobs.js';
import { createJobStore as createGuestJobStore } from '../../../packages/guest/src/host/jobs.js';

test('running jobs expose progress and settled jobs carry only their outcome', async () => {
  const jobs = createJobStore({ codeOf: (cause) => cause.code });
  let finish;
  const pending = new Promise((resolve) => { finish = resolve; });
  let report;
  const id = jobs.start('ssh-remote: /api/ssh-remote/web/open', async (signal, progress) => {
    report = progress;
    return pending;
  });
  await Promise.resolve();
  assert.deepEqual(jobs.get(id), { id, kind: 'ssh-remote: /api/ssh-remote/web/open', phase: 'running' });
  report({ phase: 'installing', fromVersion: '0.3.0-rc.1', toVersion: '0.3.0-rc.2' });
  assert.deepEqual(jobs.get(id), {
    id, kind: 'ssh-remote: /api/ssh-remote/web/open', phase: 'running',
    progress: { phase: 'installing', fromVersion: '0.3.0-rc.1', toVersion: '0.3.0-rc.2' },
  });
  finish({ ok: true, url: 'http://127.0.0.1:4567/?token=secret' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(jobs.get(id), {
    id, kind: 'ssh-remote: /api/ssh-remote/web/open', phase: 'done',
    result: { ok: true, url: 'http://127.0.0.1:4567/?token=secret' },
  });
  jobs.dispose();
});

test('the guest job store used by shell routes also exposes running progress', async () => {
  const jobs = createGuestJobStore({ codeOf: (cause) => cause.code });
  let finish;
  const pending = new Promise((resolve) => { finish = resolve; });
  let report;
  const id = jobs.start('workspace-shell:web/open', async (signal, progress) => { report = progress; return pending; });
  await Promise.resolve();
  report({ phase: 'installing_guest', fromVersion: '0.6.5', toVersion: '0.5.84' });
  assert.deepEqual(jobs.get(id), {
    id, kind: 'workspace-shell:web/open', phase: 'running',
    progress: { phase: 'installing_guest', fromVersion: '0.6.5', toVersion: '0.5.84' },
  });
  finish({ runtimeId: 'web-runtime', url: 'http://127.0.0.1:4567/?token=secret' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(jobs.get(id), {
    id, kind: 'workspace-shell:web/open', phase: 'done',
    result: { runtimeId: 'web-runtime', url: 'http://127.0.0.1:4567/?token=secret' },
  });
  jobs.dispose();
});
