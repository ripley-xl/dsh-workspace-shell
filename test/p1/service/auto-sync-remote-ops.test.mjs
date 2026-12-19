import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

import { TARGET_STATE_SCRIPT, readRemoteTargetState, applyRemoteProjection } from '../../../packages/shell/src/host/ssh-remote/auto-sync/remote-ops.js';
import { buildTargetProjection } from '../../../packages/shell/src/host/ssh-remote/auto-sync/policy.js';

const HOME = '/home/remote';
const stamp = 'fixedstamp';

function targetStateText(overrides = {}) {
  return JSON.stringify({
    manifest: {
      name: 'dsh-profile-web', dependencies: { 'dsh-restart-now': '1.5.0', 'dsh-pet': '1.0.0' },
      dsh: { profile: { bundles: ['@deepseek-ai/dsh-web-app', 'dsh-restart-now'] } },
    },
    patchText: '- id: theme\n  name: dsh-theme\n  config:\n    mode: light\n',
    preferences: {
      'profiles/web/.dsh-open-market-user.json': '{"theme":"light"}',
      'profiles/web/.dsh-secret.json': '{"token":"do-not-read"}',
      'profiles/web/.dsh-root-state.json': '{"pid":123,"theme":"runtime-state"}',
      'profiles/web/.dsh-invalid.json': 'not-json',
      'storages/dsh-ok/settings.json': '{"enabled":false}',
      'storages/dsh-ok/state.json': '{"pid":1}',
    },
    credentials: { DEEPSEEK_API_KEY: true, REMOTE_ONLY_KEY: true },
    credentialRefs: ['DEEPSEEK_API_KEY', 'REMOTE_ONLY_KEY'],
    ...overrides,
  });
}

function fakeChannel({ validate = () => ({ code: 0, stderr: '' }), credentialCode = 0 } = {}) {
  const files = new Map();
  const uploads = [];
  const commands = [];
  const credentialInputs = [];
  const channel = {
    async exec(request) {
      const script = String(request.args?.[1] ?? '');
      commands.push(request);
      if (script === 'printf %s "$HOME"') return { code: 0, stdout: HOME, stderr: '' };
      if (request.command === 'sh' && request.args?.[0] === '-lc') return { code: 0, stdout: '', stderr: '' };
      if (script.includes('&& mv -f')) {
        const paths = [...script.matchAll(/'([^']+)'/gu)].map((match) => match[1]);
        const source = paths[0];
        const destination = paths.at(-1);
        files.set(destination, files.get(source) ?? '');
        return { code: 0, stdout: '', stderr: '' };
      }
      if (script.startsWith('rm -f ')) {
        const path = [...script.matchAll(/'([^']+)'/gu)].at(-1)?.[1];
        files.delete(path);
        return { code: 0, stdout: '', stderr: '' };
      }
      if (script.includes('mkdir -p') || script.includes('cp -p')) return { code: 0, stdout: '', stderr: '' };
      if (request.command === '/usr/bin/node' && request.args?.[0] === '-e' && request.args?.[1]?.includes('process.stdout.write')) {
        return { code: 0, stdout: targetStateText(), stderr: '' };
      }
      if (request.command === '/usr/bin/node' && request.args?.[0] === interpreter.dsh && request.args?.includes('--dump-config')) {
        const verdict = validate();
        return { code: verdict.code, stdout: '', stderr: verdict.stderr ?? '' };
      }
      if (request.command === '/usr/bin/node' && request.args?.[0] === '-e' && String(request.args?.[1]).includes('createRequire')) {
        credentialInputs.push(JSON.parse(request.input));
        if (credentialCode !== 0) return { code: credentialCode, stdout: '', stderr: 'credential helper failed' };
        return { code: 0, stdout: '', stderr: '' };
      }
      return { code: 0, stdout: '', stderr: '' };
    },
    async upload(local, remote) {
      const text = await readFile(local, 'utf8');
      uploads.push(remote);
      files.set(remote, text);
    },
  };
  return { channel, files, uploads, commands, credentialInputs };
}

const interpreter = { node: '/usr/bin/node', dsh: '/opt/dsh/lib/bin.js' };

const text = { type: 'string', meta: {} };
const schemaOf = (...fields) => ({ type: 'object', meta: {}, dict: Object.fromEntries(fields.map((name) => [name, text])) });

test('remote target reader returns manifest, patch and configured credential names only', async () => {
  const fake = fakeChannel();
  const state = await readRemoteTargetState(fake.channel, { profileId: 'web', interpreter });
  assert.deepEqual(state.dependencies, { 'dsh-restart-now': '1.5.0', 'dsh-pet': '1.0.0' });
  assert.deepEqual(state.bundles, ['@deepseek-ai/dsh-web-app', 'dsh-restart-now']);
  assert.deepEqual(state.preferences, {});
  assert.deepEqual(state.credentialRefs, ['DEEPSEEK_API_KEY', 'REMOTE_ONLY_KEY']);
  assert.equal(state.manifest.name, 'dsh-profile-web');
});

test('remote apply writes manifest, validates patch, preferences, restarts and sends secrets only on stdin', async () => {
  const fake = fakeChannel();
  const desktop = {
    dependencies: { 'dsh-restart-now': '1.6.0', 'dsh-ok': '1.0.0' },
    bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-restart-now', 'dsh-ok'],
    patchText: '- id: theme\n  name: dsh-theme\n  config:\n    mode: dark\n',
    preferences: [
      { target: 'profiles/web/.dsh-open-market-user.json', text: '{"theme":"dark","cwd":"/Users/me/x"}' },
      { target: 'storages/dsh-ok/settings.json', text: '{"enabled":true,"secret":"abc"}' },
    ],
    credentials: { DEEPSEEK_API_KEY: 'secret-value', NEW_API_KEY: 'new-secret' },
    knownPlugins: [],
  };
  const target = {
    dependencies: { 'dsh-restart-now': '1.5.0', 'dsh-stale': '1.0.0', 'dsh-workspace-guest': 'file:/tmp/g.tgz' },
    bundles: ['@deepseek-ai/dsh-web-app', 'dsh-stale', 'dsh-workspace-guest'],
    patchText: `- id: theme
  name: dsh-theme
  config:
    mode: light
- id: remote-extra
  name: dsh-extra
  config:
    stale: true
- id: remote-only-secret
  name: dsh-other
  config:
    token: keep-remote-only-secret
- id: remote-only-machine
  name: dsh-other-local
  config:
    cwd: /home/anydev/only
`,
    preferences: {
      'profiles/web/.dsh-open-market-user.json': '{"theme":"light","cwd":"/home/remote/x"}',
      'storages/dsh-ok/settings.json': '{"enabled":false,"secret":"remote-secret"}',
      'profiles/web/.dsh-old.json': '{"old":true}',
    },
    credentials: { DEEPSEEK_API_KEY: true, REMOTE_ONLY_KEY: true },
  };
  const projection = buildTargetProjection({
    desktop, target, whitelist: [], managedCredentials: ['DEEPSEEK_API_KEY', 'REMOVED_KEY'],
    desktopCredentialFingerprints: { DEEPSEEK_API_KEY: 'fp1', NEW_API_KEY: 'fp2' },
    credentialFingerprints: { DEEPSEEK_API_KEY: 'old', REMOVED_KEY: 'old' },
    configSchemas: {
      theme: schemaOf('mode'),
      'remote-extra': schemaOf('x'),
    },
  });
  let restarts = 0;
  const result = await applyRemoteProjection(fake.channel, {
    profileId: 'web', interpreter, targetState: target, plan: projection, stamp,
    restartHost: async () => { restarts += 1; },
  });
  assert.equal(result.ok, true, result.error?.message);
  assert.equal(result.restarted, true);
  assert.equal(restarts, 1);
  assert.equal(result.droppedConfig.length, 0);
  assert.equal(result.credentialError, null);
  const manifest = JSON.parse(fake.files.get(`${HOME}/.dsh/profiles/web/package.json`));
  assert.equal(manifest.dependencies['dsh-restart-now'], '1.6.0');
  assert.equal(manifest.dependencies['dsh-ok'], '1.0.0');
  assert.equal(manifest.dependencies['dsh-stale'], undefined);
  assert.equal(manifest.dependencies['dsh-workspace-guest'], 'file:/tmp/g.tgz');
  assert.equal(manifest.dsh.profile.bundles.includes('dsh-ok'), true);
  assert.equal(manifest.dsh.profile.bundles.includes('dsh-stale'), false);
  assert.equal(manifest.dsh.profile.bundles.includes('dsh-workspace-guest'), true);
  const patch = fake.files.get(`${HOME}/.dsh/profiles/web/cordis.patch.yml`);
  assert.match(patch, /mode: dark/u);
  assert.doesNotMatch(patch, /remote-extra/u);
  assert.match(patch, /id: remote-only-secret[\s\S]*token: keep-remote-only-secret/u, 'remote-only credential patch entry survives an unrelated rewrite');
  assert.match(patch, /id: remote-only-machine[\s\S]*cwd: \/home\/anydev\/only/u, 'remote-only machine patch entry survives an unrelated rewrite');
  assert.equal(fake.files.has(`${HOME}/.dsh/profiles/web/.dsh-open-market-user.json`), false, 'private preference files are never written');
  assert.equal(fake.files.has(`${HOME}/.dsh/storages/dsh-ok/settings.json`), false);
  assert.equal(fake.uploads.some((remote) => remote.includes('storages/') || remote.includes('.dsh-open-market')), false);
  assert.equal(fake.credentialInputs.length, 1);
  assert.deepEqual(fake.credentialInputs[0].set, [
    { ref: 'DEEPSEEK_API_KEY', value: 'secret-value' },
    { ref: 'NEW_API_KEY', value: 'new-secret' },
  ]);
  assert.deepEqual(fake.credentialInputs[0].unset, ['REMOVED_KEY']);
  assert.equal(fake.uploads.some((remote) => remote.includes('.credentials')), false, 'secrets never use SFTP upload');
  assert.equal(fake.commands.some((command) => JSON.stringify(command.args ?? []).includes('secret-value')), false, 'secrets never appear in remote command arguments');
  assert.equal(JSON.stringify(result).includes('secret-value'), false);
});

test('patch rejection rolls back the profile and restores prior package files', async () => {
  const fake = fakeChannel({ validate: () => ({ code: 1, stderr: 'config invalid' }) });
  const desktop = {
    dependencies: { 'dsh-ok': '1.0.0' }, bundles: ['dsh-ok'], patchText: '- id: theme\n  name: dsh-theme\n  config:\n    mode: dark\n',
    preferences: [], credentials: {}, knownPlugins: [],
  };
  const target = {
    dependencies: {}, bundles: [], patchText: '- id: theme\n  name: dsh-theme\n  config:\n    mode: light\n', preferences: {}, credentials: {},
  };
  const projection = buildTargetProjection({
    desktop, target, whitelist: [], configSchemas: { theme: schemaOf('mode') },
  });
  let restarts = 0;
  const result = await applyRemoteProjection(fake.channel, {
    profileId: 'web', interpreter, targetState: target, plan: projection, stamp,
    restartHost: async () => { restarts += 1; },
  });
  assert.equal(result.ok, false);
  assert.equal(result.error?.code, 'REMOTE_SYNC_CONFIG_INVALID');
  assert.equal(fake.credentialInputs.length, 0);
  assert.ok(fake.commands.some((command) => String(command.args?.[1] ?? '').includes('cp -p')), 'backups are restored on failure');
  assert.equal(restarts, 1);
});

test('unknown remote patch entries are dropped individually and reported while valid settings survive', async () => {
  let calls = 0;
  const fake = fakeChannel({
    validate: () => {
      calls += 1;
      return calls === 1 ? { code: 0, stderr: 'patch: entry "bad-extra" not found\n' } : { code: 0, stderr: '' };
    },
  });
  const desktop = {
    dependencies: {}, bundles: [],
    patchText: '- id: good\n  name: dsh-theme\n  config:\n    mode: dark\n- id: bad-extra\n  name: dsh-official-extra\n  config:\n    enabled: true\n',
    preferences: [], credentials: {}, knownPlugins: [],
  };
  const target = { dependencies: {}, bundles: [], patchText: '', preferences: {}, credentials: {} };
  const projection = buildTargetProjection({
    desktop, target, whitelist: [],
    configSchemas: { good: schemaOf('mode'), 'bad-extra': schemaOf('enabled') },
  });
  const result = await applyRemoteProjection(fake.channel, {
    profileId: 'web', interpreter, targetState: target, plan: projection, stamp, restartHost: async () => {},
  });
  assert.equal(result.ok, true, result.error?.message);
  assert.deepEqual(result.droppedConfig, ['bad-extra']);
  assert.match(fake.files.get(`${HOME}/.dsh/profiles/web/cordis.patch.yml`), /id: good/u);
  assert.doesNotMatch(fake.files.get(`${HOME}/.dsh/profiles/web/cordis.patch.yml`), /bad-extra/u);
});

test('credential helper failure is isolated from a successful profile restart', async () => {
  const fake = fakeChannel({ credentialCode: 1 });
  const desktop = {
    dependencies: {}, bundles: [], patchText: '- id: theme\n  name: dsh-theme\n  config:\n    mode: dark\n',
    preferences: [], credentials: { DEEPSEEK_API_KEY: 'secret-value' }, knownPlugins: [],
  };
  const target = { dependencies: {}, bundles: [], patchText: '- id: theme\n  name: dsh-theme\n  config:\n    mode: light\n', preferences: {}, credentials: {} };
  const projection = buildTargetProjection({
    desktop, target, whitelist: [], desktopCredentialFingerprints: { DEEPSEEK_API_KEY: 'fp' }, credentialFingerprints: {},
    configSchemas: { theme: schemaOf('mode') },
  });
  let restarts = 0;
  const result = await applyRemoteProjection(fake.channel, {
    profileId: 'web', interpreter, targetState: target, plan: projection, stamp,
    restartHost: async () => { restarts += 1; },
  });
  assert.equal(result.ok, true);
  assert.equal(result.credentialError, 'REMOTE_SYNC_CREDENTIAL_FAILED');
  assert.equal(restarts, 1);
  assert.match(fake.files.get(`${HOME}/.dsh/profiles/web/cordis.patch.yml`), /mode: dark/u);
});

test('remote state reader ignores private storage files and returns only manifest, patch and credential refs', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-auto-sync-target-state-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dshHome = path.join(root, '.dsh');
  const profile = path.join(dshHome, 'profiles', 'web');
  const writable = path.join(dshHome, 'storages', 'dsh-ok');
  const excludedDir = path.join(dshHome, 'storages', 'dsh-secrets');
  const ledgerDir = path.join(dshHome, 'storages', 'cost-meter');
  const composerDir = path.join(dshHome, 'storages', 'dsh-composer-plus');
  await mkdir(profile, { recursive: true });
  await mkdir(writable, { recursive: true });
  await mkdir(excludedDir, { recursive: true });
  await mkdir(ledgerDir, { recursive: true });
  await mkdir(composerDir, { recursive: true });
  const tooBig = JSON.stringify({ blob: 'x'.repeat(300 * 1024) });
  const hugeLedger = JSON.stringify({ blob: 'x'.repeat(9 * 1024 * 1024) });
  await writeFile(path.join(dshHome, '.credentials.yaml'), 'version: 1\nrefs:\n  DEEPSEEK_API_KEY: dummy\nrecords: {}\n');
  await writeFile(path.join(profile, 'package.json'), JSON.stringify({
    name: 'dsh-profile-web', dependencies: { 'dsh-ok': '1.0.0' },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-web-app', 'dsh-ok'] } },
  }));
  await writeFile(path.join(profile, 'cordis.patch.yml'), '- id: kept\n  name: dsh-ok\n  config:\n    enabled: true\n');
  await writeFile(path.join(profile, '.dsh-open-market-user.json'), JSON.stringify({ theme: 'dark' }));
  await writeFile(path.join(profile, '.dsh-root-state.json'), JSON.stringify({ pid: 42, theme: 'runtime' }));
  await writeFile(path.join(profile, '.dsh-invalid.json'), 'not-json');
  await writeFile(path.join(profile, '.dsh-secret.json'), JSON.stringify({ token: 'hidden' }));
  await writeFile(path.join(profile, '.dsh-too-big.json'), tooBig);
  await writeFile(path.join(writable, 'settings.json'), JSON.stringify({ enabled: true }));
  await writeFile(path.join(writable, 'state.json'), JSON.stringify({ mode: 'stateful' }));
  await writeFile(path.join(writable, 'active.json'), JSON.stringify({ mode: 'active' }));
  await writeFile(path.join(writable, 'cache.json'), JSON.stringify({ mode: 'cache' }));
  await writeFile(path.join(writable, 'bad.json'), 'not-json');
  await writeFile(path.join(writable, 'host-state.json'), JSON.stringify({ host: 'runtime', mode: 'host' }));
  await writeFile(path.join(writable, 'too-big.json'), tooBig);
  await writeFile(path.join(writable, 'notes.txt'), 'ignored');
  await writeFile(path.join(excludedDir, 'private.json'), JSON.stringify({ theme: 'private-dir' }));
  await writeFile(path.join(ledgerDir, 'ledger.json'), hugeLedger);
  await writeFile(path.join(composerDir, 'board-progress.json'), JSON.stringify({ mode: 'fast' }));
  await writeFile(path.join(composerDir, 'resume.json'), JSON.stringify({ on: false, sessions: [] }));
  await writeFile(path.join(composerDir, 'active.json'), JSON.stringify({ day: '2026-12-19' }));
  await writeFile(path.join(composerDir, 'assistant.json'), JSON.stringify({ sessionId: 'session-1' }));
  await writeFile(path.join(composerDir, 'session-branches.json'), JSON.stringify({ session: { branch: 'main' } }));

  const run = spawnSync(process.execPath, ['-e', TARGET_STATE_SCRIPT, 'web'], {
    env: { ...process.env, HOME: root }, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
  });
  assert.equal(run.status, 0, run.stderr);
  const parsed = JSON.parse(run.stdout);
  assert.equal(Object.hasOwn(parsed, 'preferences'), false, 'private preference files never cross SSH');
  assert.deepEqual(parsed.credentialRefs, ['DEEPSEEK_API_KEY']);
  assert.equal(parsed.manifest.name, 'dsh-profile-web');
  assert.match(parsed.patchText, /id: kept/u);
});

test('whitespace-only or formatting-only patch differences do not upload, install or restart', async () => {
  const remoteText = '# Remote header\n\n- id: theme\n  name: dsh-theme\n  config:\n    mode: light\n\n';
  const desktopText = '- id: theme\n  name: dsh-theme\n  config:\n    mode: light\n';
  const target = {
    dependencies: {}, bundles: [], patchText: remoteText, preferences: {}, credentials: {}, manifest: { name: 'profile' },
  };
  const projection = buildTargetProjection({
    desktop: { dependencies: {}, bundles: [], patchText: desktopText, preferences: [], credentials: {}, knownPlugins: [] },
    target, whitelist: [],
    configSchemas: { theme: schemaOf('mode') },
  });
  assert.equal(projection.changed, false);
  assert.equal(projection.patch.changed, false);
  assert.equal(projection.patch.text, remoteText);
  const fake = fakeChannel();
  let restarts = 0;
  const result = await applyRemoteProjection(fake.channel, {
    profileId: 'web', interpreter, targetState: target, plan: projection, stamp,
    restartHost: async () => { restarts += 1; },
  });
  assert.equal(result.ok, true);
  assert.equal(result.profileChanged, false);
  assert.equal(result.restarted, false);
  assert.equal(restarts, 0);
  assert.equal(fake.uploads.length, 0);
  assert.equal(fake.commands.filter((command) => command.args?.[0] === '-lc').length, 0, 'no remote profile install command');
  assert.equal(fake.files.size, 0);
});
