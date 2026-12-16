import assert from 'node:assert/strict';
import test from 'node:test';

import { createJobStore } from '../../../packages/manager/src/host/jobs.js';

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
