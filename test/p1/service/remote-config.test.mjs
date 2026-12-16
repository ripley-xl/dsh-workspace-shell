import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  appendRemotePatch, missingPatchEntries, parsePatchEntries, planPatchSync, readLocalProfilePatch,
} from '../../../packages/shell/src/host/ssh-remote/remote-config.js';

const LOCAL = `- id: ui-theme
  name: "@deepseek-ai/dsh-client-ui-theme"
  config:
    preference: dark
- id: agent-default-model
  name: "@deepseek-ai/dsh-agent-default-model"
  config:
    provider: dsh-opencode-go
- id: workspace-shell
  name: dsh-workspace-shell
`;

const REMOTE = `- id: ui-theme
  name: "@deepseek-ai/dsh-client-ui-theme"
  config:
    preference: light
`;

test('patch entries are split on top-level ids and keep their bodies', () => {
  const entries = parsePatchEntries(LOCAL);
  assert.deepEqual(entries.map((entry) => entry.id), ['ui-theme', 'agent-default-model', 'workspace-shell']);
  assert.match(entries[1].block, /provider: dsh-opencode-go/u);
  assert.equal(parsePatchEntries('').length, 0);
});

test('machine-specific entries are skipped, not copied', () => {
  const local = `${LOCAL}- id: plugin-manager\n  name: "@deepseek-ai/dsh-plugin-manager"\n  config:\n    pnpmCommand: /Users/me/.dsh/bin/pnpm11\n`;
  const plan = planPatchSync({ localText: local, remoteText: REMOTE });
  assert.deepEqual(plan.append.map((entry) => entry.id), ['agent-default-model']);
  assert.deepEqual(plan.skipped, [
    { id: 'workspace-shell', reason: 'desktop-only' },
    { id: 'plugin-manager', reason: 'machine-specific' },
  ]);
});

test('only missing, non-Desktop entries are aligned', () => {
  const missing = missingPatchEntries({ localText: LOCAL, remoteText: REMOTE });
  assert.deepEqual(missing.map((entry) => entry.id), ['agent-default-model']);
});

test('a local profile patch is read from the DSH home and missing files read as empty', async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'remote-config-home-'));
  try {
    assert.equal(await readLocalProfilePatch(home, 'web'), '');
    const dir = path.join(home, 'profiles', 'web');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'cordis.patch.yml'), LOCAL);
    assert.equal(await readLocalProfilePatch(home, 'web'), LOCAL);
    await assert.rejects(readLocalProfilePatch(home, '../escape'), (error) => error.code === 'INVALID_REQUEST');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

function fakeChannel(overrides = {}) {
  const calls = [];
  const uploads = [];
  const channel = {
    calls,
    uploads,
    async exec(request) {
      const script = String(request.args?.[1] ?? '');
      if (script.includes('printf %s "$HOME"')) return { code: 0, stdout: '/home/user', stderr: '' };
      if (request.command === 'sh' && script.includes('test -f')) {
        return { code: 0, stdout: overrides.patchExists === false ? 'no\n' : 'yes\n', stderr: '' };
      }
      calls.push(request);
      if (request.command === 'cp') return { code: 0, stdout: '', stderr: '' };
      if (request.command === 'sh' && (script.startsWith('mv -f ') || script.startsWith('rm -f '))) {
        return { code: 0, stdout: '', stderr: '' };
      }
      if (request.command === '/usr/bin/node') {
        if (overrides.dumpConfigThrow) throw new Error('the channel closed during validation');
        if (typeof overrides.dumpConfig === 'function') return overrides.dumpConfig();
        return { code: overrides.dumpConfigCode ?? 0, stdout: '[]\n', stderr: overrides.dumpConfigStderr ?? '' };
      }
      return { code: 0, stdout: '', stderr: '' };
    },
    async upload(local, remote) {
      uploads.push({ local, remote });
      return undefined;
    },
  };
  return channel;
}

test('missing entries are uploaded and the Host loader validates the result', async () => {
  const channel = fakeChannel();
  const entries = missingPatchEntries({ localText: LOCAL, remoteText: REMOTE });
  const result = await appendRemotePatch(channel, {
    argv: ['/usr/bin/node', '/usr/bin/dsh'],
    profileId: 'web',
    remoteText: REMOTE,
    entries,
    stamp: 'test1',
  });
  assert.deepEqual(result.appended, ['agent-default-model']);
  assert.equal(result.error, null);
  assert.equal(result.restored ?? null, null, 'a successful append never touches the backup');
  assert.equal(channel.uploads.length, 1, 'the merged file is uploaded once');
  assert.match(channel.uploads[0].remote, /cordis\.patch\.yml\.sync-test1$/u);
  assert.ok(channel.calls.some((call) => call.command === '/usr/bin/node' && call.args.includes('--dump-config')));
  assert.ok(channel.calls.some((call) => call.command === 'cp'), 'the live file is backed up before it is replaced');
});

test('a rejected merge restores the previous file and reports the reason', async () => {
  const channel = fakeChannel({ dumpConfigCode: 1 });
  const entries = missingPatchEntries({ localText: LOCAL, remoteText: REMOTE });
  const result = await appendRemotePatch(channel, {
    argv: ['/usr/bin/node', '/usr/bin/dsh'], profileId: 'web', remoteText: REMOTE, entries, stamp: 'test2',
  });
  assert.deepEqual(result.appended, []);
  assert.equal(result.restored, true);
  assert.match(result.error, /rejected/u);
  const restore = channel.calls.filter((call) => call.command === 'sh' && /mv -f .*\.bak-sync-test2/.test(String(call.args?.[1] ?? '')));
  assert.equal(restore.length, 1, 'the backup is moved back over the live file');
});

test('a rejected merge on a profile without a patch file removes the merged file', async () => {
  // A fresh remote profile has no cordis.patch.yml: "restore" means deleting
  // the merged file again, because there was nothing to move back.
  const channel = fakeChannel({ dumpConfigCode: 1, patchExists: false });
  const entries = missingPatchEntries({ localText: LOCAL, remoteText: REMOTE });
  const result = await appendRemotePatch(channel, {
    argv: ['/usr/bin/node', '/usr/bin/dsh'], profileId: 'web', remoteText: '', entries, stamp: 'test3',
  });
  assert.deepEqual(result.appended, []);
  assert.equal(result.restored, true);
  assert.match(result.error, /rejected/u);
  const removal = channel.calls.filter((call) => call.command === 'sh' && /rm -f .*cordis\.patch\.yml'?$/u.test(String(call.args?.[1] ?? '')));
  assert.equal(removal.length, 1, 'the file that did not exist before is gone again');
  assert.equal(channel.calls.some((call) => call.command === 'cp'), false, 'nothing was backed up');
});

test('entries the Host does not know are dropped and the accepted rest stays', async () => {
  const local = `${LOCAL}- id: beta-entry\n  name: beta\n`;
  let checks = 0;
  const channel = fakeChannel({
    dumpConfig: () => {
      checks += 1;
      return checks === 1
        ? { code: 0, stdout: '[]\n', stderr: 'patch: entry "beta-entry" not found\n' }
        : { code: 0, stdout: '[]\n', stderr: '' };
    },
  });
  const entries = missingPatchEntries({ localText: local, remoteText: REMOTE });
  assert.deepEqual(entries.map((entry) => entry.id), ['agent-default-model', 'beta-entry']);
  const result = await appendRemotePatch(channel, {
    argv: ['/usr/bin/node', '/usr/bin/dsh'], profileId: 'web', remoteText: REMOTE, entries, stamp: 'test4',
  });
  assert.deepEqual(result.appended, ['agent-default-model']);
  assert.deepEqual(result.dropped, ['beta-entry']);
  assert.equal(result.error, null);
  assert.equal(channel.uploads.length, 2, 'one write per convergence round');
  assert.equal(channel.calls.some((call) => call.command === 'sh' && /mv -f .*\.bak-sync-test4/.test(String(call.args?.[1] ?? ''))), false,
    'a converged append is never rolled back');
});

test('when every entry is unknown the original file is restored', async () => {
  const channel = fakeChannel({ dumpConfigStderr: 'patch: entry "agent-default-model" not found\n' });
  const entries = missingPatchEntries({ localText: LOCAL, remoteText: REMOTE });
  const result = await appendRemotePatch(channel, {
    argv: ['/usr/bin/node', '/usr/bin/dsh'], profileId: 'web', remoteText: REMOTE, entries, stamp: 'test5',
  });
  assert.deepEqual(result.appended, []);
  assert.deepEqual(result.dropped, ['agent-default-model']);
  assert.equal(result.error, null, 'dropping everything is an alignment outcome, not a failure');
  assert.equal(result.restored, true);
  assert.equal(channel.calls.some((call) => call.command === 'sh' && /mv -f .*\.bak-sync-test5/.test(String(call.args?.[1] ?? ''))), true,
    'the profile keeps exactly the file it had before');
});

test('a channel failure after the replace still attempts the restore', async () => {
  const channel = fakeChannel({ dumpConfigThrow: true });
  const entries = missingPatchEntries({ localText: LOCAL, remoteText: REMOTE });
  await assert.rejects(
    appendRemotePatch(channel, {
      argv: ['/usr/bin/node', '/usr/bin/dsh'], profileId: 'web', remoteText: REMOTE, entries, stamp: 'test6',
    }),
    () => true,
    'the transport error surfaces to the sync runner',
  );
  assert.equal(channel.calls.some((call) => call.command === 'sh' && /mv -f .*\.bak-sync-test6/.test(String(call.args?.[1] ?? ''))), true,
    'the live file is not left unvalidated');
});
