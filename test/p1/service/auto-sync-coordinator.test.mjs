import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { AutoSyncStore } from '../../../packages/shell/src/host/ssh-remote/auto-sync/store.js';
import { createAutoSyncCoordinator } from '../../../packages/shell/src/host/ssh-remote/auto-sync/coordinator.js';
import { digest, readPluginTitles } from '../../../packages/shell/src/host/ssh-remote/auto-sync/desktop-state.js';
import { defaultWhitelist } from '../../../packages/shell/src/host/ssh-remote/auto-sync/policy.js';

function desktop(overrides = {}) {
  const dependencies = overrides.dependencies ?? { 'dsh-ok': '1.0.0' };
  const bundles = overrides.bundles ?? ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-ok'];
  const patchText = overrides.patchText ?? '';
  const preferences = overrides.preferences ?? [];
  const credentials = overrides.credentials ?? {};
  const publicState = { dependencies, bundles, patchText, preferences, owners: overrides.owners ?? {}, knownPlugins: Object.keys(dependencies) };
  const state = {
    ...publicState,
    credentials,
    credentialRefs: Object.keys(credentials),
    publicFingerprint: digest(publicState),
    credentialFingerprint: digest(Object.entries(credentials).sort(([a], [b]) => a.localeCompare(b))),
  };
  return state;
}

function targetState(overrides = {}) {
  const dependencies = overrides.dependencies ?? {};
  const bundles = overrides.bundles ?? [];
  return {
    dependencies, bundles, patchText: overrides.patchText ?? '',
    preferences: overrides.preferences ?? {}, credentials: overrides.credentials ?? {},
    credentialRefs: overrides.credentialRefs ?? [], manifest: overrides.manifest ?? { name: 'dsh-profile-web' },
    knownPlugins: Object.keys(dependencies),
  };
}

async function fixture(t, { desk = desktop(), target = targetState(), applyTarget, configSchemas = null } = {}) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'dsh-auto-sync-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const store = new AutoSyncStore({ file: path.join(home, 'state.json') });
  let local = desk;
  let remote = target;
  const calls = [];
  let available = true;
  const targetObject = {
    key: 'host-1:web', hostId: 'host-1', hostName: 'anydev', profileId: 'web', channel: { closed: false }, interpreter: { node: 'node', dsh: 'dsh' },
    async restartHost() { calls.push({ restart: true }); },
  };
  const apply = applyTarget ?? (async (_target, options) => {
    calls.push({ plan: options.plan, targetState: options.targetState });
    if (options.plan.changed) {
      remote = targetState({
        dependencies: options.plan.plugins.dependencies, bundles: options.plan.plugins.bundles,
        patchText: options.plan.patch.text, preferences: Object.fromEntries(options.plan.preferences.writes.map((file) => [file.target, file.text])),
        credentials: { ...remote.credentials, ...Object.fromEntries(options.plan.credentials.set.map((item) => [item.ref, item.ref])) },
      });
    }
    return { ok: true, profileChanged: options.plan.changed, restarted: options.plan.changed, rejectedConfig: [] };
  });
  const coordinator = createAutoSyncCoordinator({
    home, store, readDesktop: async () => local,
    configSchemas,
    listTargets: async () => available ? [targetObject] : [],
    readTarget: async () => remote,
    applyTarget: apply,
  });
  t.after(() => coordinator.dispose());
  return { home, store, coordinator, calls, targetObject, setDesktop: (value) => { local = value; }, setTarget: (value) => { remote = value; }, setAvailable: (value) => { available = value; } };
}

test('store persists the Desktop-wide whitelist and safe target metadata only', async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'dsh-sync-store-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const file = path.join(home, 'state.json');
  const store = new AutoSyncStore({ file });
  assert.deepEqual((await store.load()).whitelist, [...defaultWhitelist()].sort());
  await store.setWhitelisted('dsh-ok', true);
  await store.setWhitelisted('dsh-ok', false);
  assert.deepEqual(store.snapshot().whitelist, [...defaultWhitelist()].sort());
  await store.setTarget('host-1:web', {
    hostId: 'host-1', hostName: 'anydev', profileId: 'web', status: 'synced', counts: { plugins: 1, config: 2, preferences: 1 },
    autoExcluded: [{ scope: 'config', target: 'dsh-ok', field: 'cwd', reason: 'machine-specific' }],
    managedCredentials: ['DEEPSEEK_API_KEY'], credentialFingerprints: { DEEPSEEK_API_KEY: 'a'.repeat(64) },
    credentialOwners: { DEEPSEEK_API_KEY: 'dsh-openai' },
    secret: 'must-not-persist',
  });
  const reopened = new AutoSyncStore({ file });
  const loaded = await reopened.load();
  assert.equal(loaded.targets['host-1:web'].managedCredentials[0], 'DEEPSEEK_API_KEY');
  assert.equal(JSON.stringify(loaded).includes('must-not-persist'), false);
  assert.equal(reopened.snapshot().targets['host-1:web'].credentialFingerprints.DEEPSEEK_API_KEY, 'a'.repeat(64));
});

test('first tick applies strict mirror once; a changed Desktop triggers a second apply and no-op ticks do nothing', async (t) => {
  const f = await fixture(t);
  await f.coordinator.tick();
  assert.equal(f.calls.length, 1);
  const first = f.calls[0].plan;
  assert.deepEqual(first.plugins.install, [{ name: 'dsh-ok', spec: '1.0.0', reason: 'missing' }]);
  let stored = f.store.snapshot().targets['host-1:web'];
  assert.equal(stored.status, 'synced');
  assert.equal(stored.counts.plugins, 1);
  assert.deepEqual(stored.knownPlugins, ['dsh-ok']);
  await f.coordinator.tick(true);
  assert.equal(f.calls.length, 2, 'force retry can run even without a local change');
  const before = f.calls.length;
  await f.coordinator.tick();
  assert.equal(f.calls.length, before, 'unchanged Desktop does not write again');
  f.setDesktop(desktop({ dependencies: { 'dsh-ok': '1.1.0' } }));
  await f.coordinator.tick();
  assert.equal(f.calls.length, before + 1);
  stored = f.store.snapshot().targets['host-1:web'];
  assert.equal(stored.status, 'synced');
});

test('a stale auto-incompatible record clears when the target already matches the Desktop spec', async (t) => {
  const f = await fixture(t, {
    desk: desktop({ dependencies: { 'dsh-ok': '1.0.0' } }),
    target: targetState({ dependencies: { 'dsh-ok': '1.0.0' }, bundles: ['@deepseek-ai/dsh-web-app', 'dsh-ok'] }),
  });
  await f.store.setTarget('host-1:web', {
    hostId: 'host-1', hostName: 'anydev', profileId: 'web', status: 'synced',
    autoIncompatible: { 'dsh-ok': { version: '1.0.0', reason: 'REMOTE_OPERATION_FAILED' } },
  });
  await f.coordinator.tick();
  const stored = f.store.snapshot().targets['host-1:web'];
  assert.deepEqual(stored.autoIncompatible, {});
});

test('global whitelist exempts whole plugins and remote extras; unchecking restores strict mirror; infrastructure is locked', async (t) => {
  const f = await fixture(t, {
    desk: desktop({ dependencies: { 'dsh-ok': '1.0.0', 'dsh-pet': '1.0.0', 'dsh-workspace-shell': 'file:/tmp/shell.tgz' } }),
    target: targetState({ dependencies: { 'dsh-remote-only': '2.0.0', 'dsh-pet': '0.5.0' }, bundles: ['dsh-pet', 'dsh-remote-only'] }),
  });
  await f.coordinator.tick();
  // dsh-pet is a preset whitelist entry: neither install/update nor remote plugin its config touched.
  let plan = f.calls.at(-1).plan;
  assert.equal(plan.plugins.install.some((item) => item.name === 'dsh-pet'), false);
  assert.deepEqual(plan.plugins.remove, ['dsh-remote-only']);
  await assert.rejects(f.coordinator.setWhitelisted('dsh-workspace-shell', true), { code: 'INVALID_REQUEST' });
  await assert.rejects(f.coordinator.setWhitelisted('dsh-workspace-guest', false), { code: 'INVALID_REQUEST' });
  await f.coordinator.setWhitelisted('dsh-pet', false);
  await f.coordinator.tick();
  plan = f.calls.at(-1).plan;
  assert.deepEqual(plan.plugins.install.find((item) => item.name === 'dsh-pet'), { name: 'dsh-pet', spec: '1.0.0', reason: 'update' });
  const remoteExtra = targetState({ dependencies: { 'dsh-remote-only': '2.0.0' }, bundles: ['dsh-remote-only'] });
  f.setTarget(remoteExtra);
  await f.coordinator.setWhitelisted('dsh-remote-only', true);
  await f.coordinator.tick();
  plan = f.calls.at(-1).plan;
  assert.equal(plan.plugins.remove.includes('dsh-remote-only'), false);
  assert.equal(plan.plugins.dependencies['dsh-remote-only'], '2.0.0');
  const ui = await f.coordinator.stateForUi();
  const locked = ui.plugins.find((item) => item.name === 'dsh-workspace-shell');
  assert.equal(locked.locked, true);
  assert.equal(locked.platformOnly, 'desktop');
  assert.equal(ui.plugins.find((item) => item.name === 'dsh-workspace-guest').platformOnly, 'web');
});

test('an install failure marks new plugin versions incompatible and the next tick retries without them; Desktop upgrade retries', async (t) => {
  let fail = true;
  const f = await fixture(t, {
    applyTarget: async (_target, options) => {
      f.calls.push({ plan: options.plan });
      if (fail) return { ok: false, error: Object.assign(new Error('install failed'), { code: 'REMOTE_SYNC_INSTALL_FAILED' }) };
      return { ok: true, profileChanged: options.plan.changed, rejectedConfig: [] };
    },
  });
  await f.coordinator.tick();
  let stored = f.store.snapshot().targets['host-1:web'];
  assert.equal(stored.status, 'pending');
  assert.deepEqual(stored.autoIncompatible['dsh-ok'], { version: '1.0.0', reason: 'REMOTE_SYNC_INSTALL_FAILED' });
  fail = false;
  await f.coordinator.tick();
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[1].plan.plugins.install.length, 0, 'incompatible version is not retried in a loop');
  stored = f.store.snapshot().targets['host-1:web'];
  assert.equal(stored.status, 'synced');
  assert.equal(stored.autoIncompatible['dsh-ok'].version, '1.0.0');
  f.setDesktop(desktop({ dependencies: { 'dsh-ok': '1.1.0' } }));
  await f.coordinator.tick();
  assert.equal(f.calls.length, 3);
  assert.deepEqual(f.calls[2].plan.plugins.install, [{ name: 'dsh-ok', spec: '1.1.0', reason: 'missing' }]);
  stored = f.store.snapshot().targets['host-1:web'];
  assert.deepEqual(stored.autoIncompatible, {});
});

test('API keys sync by fingerprint, alias updates do not restart profile, and Desktop deletions remove only managed keys', async (t) => {
  const f = await fixture(t, {
    desk: desktop({ credentials: { DEEPSEEK_API_KEY: 'secret-one', KIMI_API_KEY: 'same' } }),
  });
  await f.coordinator.tick();
  let plan = f.calls.at(-1).plan;
  assert.deepEqual(plan.credentials.set, [{ ref: 'DEEPSEEK_API_KEY', value: 'secret-one' }, { ref: 'KIMI_API_KEY', value: 'same' }]);
  let stored = f.store.snapshot().targets['host-1:web'];
  assert.deepEqual(stored.managedCredentials, ['DEEPSEEK_API_KEY', 'KIMI_API_KEY']);
  assert.equal(stored.credentialFingerprints.DEEPSEEK_API_KEY, digest('DEEPSEEK_API_KEY\u0000secret-one'));
  assert.equal(JSON.stringify(stored).includes('secret-one'), false);
  const publicUi = await f.coordinator.stateForUi();
  assert.equal(JSON.stringify(publicUi).includes('secret-one'), false);
  f.setDesktop(desktop({ credentials: { DEEPSEEK_API_KEY: 'secret-two', KIMI_API_KEY: 'same' } }));
  await f.coordinator.tick();
  plan = f.calls.at(-1).plan;
  assert.deepEqual(plan.credentials.set, [{ ref: 'DEEPSEEK_API_KEY', value: 'secret-two' }]);
  assert.equal(plan.plugins.manifestChanged, false);
  assert.equal(plan.patch.changed, false);
  assert.equal(plan.preferences.writes.length, 0);
  stored = f.store.snapshot().targets['host-1:web'];
  assert.equal(stored.credentialFingerprints.DEEPSEEK_API_KEY, digest('DEEPSEEK_API_KEY\u0000secret-two'));
  // Desktop removes DEEPSEEK; KIMI remains; a remote-only key is never touched.
  f.setDesktop(desktop({ credentials: { KIMI_API_KEY: 'same' } }));
  await f.coordinator.tick(true);
  plan = f.calls.at(-1).plan;
  assert.deepEqual(plan.credentials.unset, ['DEEPSEEK_API_KEY']);
  assert.deepEqual(plan.credentials.set, []);
  stored = f.store.snapshot().targets['host-1:web'];
  assert.deepEqual(stored.managedCredentials, ['KIMI_API_KEY']);
  assert.equal(JSON.stringify(stored).includes('secret'), false);
});

test('credential failure is recorded separately without aborting a successful profile sync', async (t) => {
  const f = await fixture(t, {
    desk: desktop({ credentials: { DEEPSEEK_API_KEY: 'secret' } }),
    applyTarget: async (_target, options) => {
      f.calls.push({ plan: options.plan });
      return { ok: true, profileChanged: options.plan.changed, rejectedConfig: [], credentialError: 'REMOTE_SYNC_CREDENTIAL_FAILED' };
    },
  });
  await f.coordinator.tick();
  const stored = f.store.snapshot().targets['host-1:web'];
  assert.equal(stored.status, 'attention');
  assert.equal(stored.attention[0].reason, 'REMOTE_SYNC_CREDENTIAL_FAILED');
  assert.equal(JSON.stringify(stored).includes('secret'), false);
  await f.coordinator.retry('host-1');
  assert.equal(f.store.snapshot().targets['host-1:web'].status, 'pending');
  assert.deepEqual(f.store.snapshot().targets['host-1:web'].attention, []);
});

test('disconnected targets remain pending and sync once the connection returns', async (t) => {
  const f = await fixture(t);
  f.setAvailable(false);
  await f.coordinator.tick();
  assert.equal(Object.keys(f.store.snapshot().targets).length, 0, 'a never-seen offline target is not marked synced');
  f.setAvailable(true);
  await f.coordinator.tick(true);
  assert.equal(f.store.snapshot().targets['host-1:web'].status, 'synced');
  f.setAvailable(false);
  await f.coordinator.tick(true);
  const pending = f.store.snapshot().targets['host-1:web'];
  assert.equal(pending.status, 'pending');
  assert.equal(pending.fingerprint, null);
  const before = f.calls.length;
  f.setAvailable(true);
  await f.coordinator.tick();
  assert.equal(f.calls.length, before + 1);
  assert.equal(f.store.snapshot().targets['host-1:web'].status, 'synced');
});

test('machine-specific and rejected config exclusions are stored as safe read-only diagnostics and do not need attention', async (t) => {
  const localPatch = '- id: local-entry\n  name: dsh-local\n  config:\n    cwd: /Users/me/project\n    token: abc\n';
  const f = await fixture(t, {
    desk: desktop({ dependencies: { 'dsh-local': '1.0.0', 'dsh-ok': '1.0.0' }, patchText: localPatch }),
    target: targetState({ patchText: '- id: keep\n  name: dsh-other\n  config:\n    command: /home/anydev/bin/tool\n' }),
    configSchemas: {
      'local-entry': { type: 'object', meta: {}, dict: {
        cwd: { type: 'string', meta: {} },
        token: { type: 'string', meta: { role: 'secret' } },
      } },
    },
  });
  await f.coordinator.tick();
  const stored = f.store.snapshot().targets['host-1:web'];
  assert.equal(stored.status, 'synced');
  assert.ok(stored.autoExcluded.some((item) => item.scope === 'config' && item.field === 'local-entry.cwd' && item.reason === 'machine-specific'));
  assert.ok(stored.autoExcluded.some((item) => item.scope === 'config' && item.field === 'local-entry.token' && item.reason === 'secret-or-credential'));
  assert.equal(JSON.stringify(stored).includes('/Users/me/project'), false);
  assert.equal(JSON.stringify(stored).includes('abc'), false);
  const ui = await f.coordinator.stateForUi();
  assert.equal(ui.targets[0].status, 'synced');
  assert.ok(ui.targets[0].autoExcluded.length >= 1);
  assert.equal('attention' in ui.targets[0], true);
  assert.equal(ui.targets[0].attention.length, 0);
});

test('legacy standalone SSH manager name from old sync state is hidden and not carried forward', async (t) => {
  const f = await fixture(t);
  await f.store.load();
  await f.store.setTarget('host-1:web', {
    hostId: 'host-1', hostName: 'anydev', profileId: 'web', status: 'synced', fingerprint: null,
    knownPlugins: ['@local/dsh-ssh-remote', 'dsh-ok'],
  });
  await f.coordinator.tick(true);
  const stored = f.store.snapshot().targets['host-1:web'];
  assert.equal(stored.knownPlugins.includes('@local/dsh-ssh-remote'), false);
  assert.ok(stored.knownPlugins.includes('dsh-ok'));
  const ui = await f.coordinator.stateForUi();
  assert.equal(ui.plugins.some((plugin) => plugin.name === '@local/dsh-ssh-remote'), false);
  assert.equal(ui.locked.includes('@local/dsh-ssh-remote'), false);
  assert.deepEqual(ui.plugins.find((plugin) => plugin.name === 'dsh-workspace-shell')?.platformOnly, 'desktop');
});

test('UI plugin catalog exposes localized titles from installed locales with internal fallbacks', async (t) => {
  const f = await fixture(t, { desk: desktop({ dependencies: { 'dsh-ok': '1.0.0' } }) });
  const writeLocale = async (plugin, locale, title) => {
    const dir = path.join(f.home, 'profiles', 'desktop', 'node_modules', ...plugin.split('/'), 'locale');
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, `${locale}.json`), JSON.stringify({ meta: { title } }));
  };
  await writeLocale('dsh-ok', 'zh', '好用插件');
  await writeLocale('dsh-ok', 'en', 'Nice Plugin');
  await writeLocale('dsh-workspace-shell', 'zh', '工作区与 SSH 远程');
  await writeLocale('dsh-workspace-shell', 'en', 'Workspace & SSH Remote');
  await f.coordinator.tick();
  const ui = await f.coordinator.stateForUi();
  const find = (name) => ui.plugins.find((plugin) => plugin.name === name);
  assert.deepEqual({ title: find('dsh-ok').title, titleEn: find('dsh-ok').titleEn }, { title: '好用插件', titleEn: 'Nice Plugin' });
  assert.deepEqual({ title: find('dsh-workspace-shell').title, titleEn: find('dsh-workspace-shell').titleEn }, { title: '工作区与 SSH 远程', titleEn: 'Workspace & SSH Remote' });
  assert.equal(find('dsh-workspace-guest').title, '远端工作区 Guest');
  assert.equal(find('dsh-pet').title, '桌面宠物');
  const fallbackTitles = await readPluginTitles({ home: f.home, names: ['dsh-kimi-subscription', '@local/dsh-preset-whale-maid', 'unknown-plugin'] });
  assert.equal(fallbackTitles['dsh-kimi-subscription'].zh, 'Kimi 订阅');
  assert.equal(fallbackTitles['@local/dsh-preset-whale-maid'].zh, '鲸鱼女仆预设');
  assert.deepEqual(fallbackTitles['unknown-plugin'], { zh: 'unknown-plugin', en: 'unknown-plugin' });
});

test('a successful retry clears stale apply attention so the card no longer stays on 需要处理', async (t) => {
  let attempt = 0;
  const f = await fixture(t, {
    desk: desktop({ dependencies: {}, bundles: [] }),
    applyTarget: async (_target, options) => {
      f.calls.push({ plan: options.plan });
      attempt += 1;
      if (attempt === 1) return { ok: false, error: Object.assign(new Error('invalid config'), { code: 'REMOTE_SYNC_CONFIG_INVALID' }) };
      return { ok: true, profileChanged: false, rejectedConfig: [] };
    },
  });
  await f.coordinator.tick();
  let stored = f.store.snapshot().targets['host-1:web'];
  assert.equal(stored.status, 'error');
  assert.equal(stored.lastError, 'REMOTE_SYNC_CONFIG_INVALID');
  assert.deepEqual(stored.attention, [{ scope: 'apply', field: 'host-1:web', reason: 'REMOTE_SYNC_CONFIG_INVALID' }]);
  await f.coordinator.retry('host-1');
  stored = f.store.snapshot().targets['host-1:web'];
  assert.equal(stored.status, 'pending');
  assert.deepEqual(stored.attention, [], 'retry clears the previous failure badge while waiting');
  await f.coordinator.tick();
  assert.equal(f.calls.length, 2);
  stored = f.store.snapshot().targets['host-1:web'];
  assert.equal(stored.status, 'synced');
  assert.equal(stored.lastError, null);
  assert.deepEqual(stored.attention, []);
});

test('an SSH transport failure during apply stays pending without attention and succeeds after reconnect', async (t) => {
  let attempt = 0;
  const f = await fixture(t, {
    desk: desktop({ dependencies: {}, bundles: [] }),
    applyTarget: async (_target, options) => {
      f.calls.push({ plan: options.plan });
      attempt += 1;
      if (attempt === 1) return { ok: false, error: Object.assign(new Error('channel closed'), { code: 'SSH_CONNECTION_FAILED' }) };
      return { ok: true, profileChanged: false, rejectedConfig: [] };
    },
  });
  await f.coordinator.tick();
  let stored = f.store.snapshot().targets['host-1:web'];
  assert.equal(stored.status, 'pending');
  assert.equal(stored.lastError, 'SSH_CONNECTION_FAILED');
  assert.deepEqual(stored.attention, []);
  assert.deepEqual(stored.autoIncompatible, {});
  assert.equal(stored.fingerprint, null);
  const ui = await f.coordinator.stateForUi();
  assert.equal(ui.targets[0].status, 'pending');
  assert.equal(ui.targets[0].attention.length, 0);
  await f.coordinator.tick();
  assert.equal(f.calls.length, 2);
  stored = f.store.snapshot().targets['host-1:web'];
  assert.equal(stored.status, 'synced');
  assert.equal(stored.lastError, null);
  assert.deepEqual(stored.attention, []);
});

test('a no-op poll clears a persisted stale apply attention after restart without reapplying', async (t) => {
  const f = await fixture(t);
  await f.coordinator.tick();
  const applyCalls = f.calls.length;
  await f.store.setTarget('host-1:web', {
    status: 'attention', lastError: 'SSH_CONNECTION_FAILED', fingerprint: f.store.snapshot().targets['host-1:web'].fingerprint,
    attention: [{ scope: 'apply', field: 'host-1:web', reason: 'SSH_CONNECTION_FAILED' }],
  });
  f.coordinator.markDirty();
  await f.coordinator.tick();
  assert.equal(f.calls.length, applyCalls, 'already-applied Desktop state must not be applied again');
  const stored = f.store.snapshot().targets['host-1:web'];
  assert.equal(stored.status, 'synced');
  assert.equal(stored.lastError, null);
  assert.deepEqual(stored.attention, []);
});
