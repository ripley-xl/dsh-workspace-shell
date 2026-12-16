import assert from 'node:assert/strict';
import test from 'node:test';

import {
  defaultWhitelist, normalizeWhitelist, pluginGroup, planPluginMirror, planPatchMirror,
  planPreferenceMirror, planCredentialMirror, buildTargetProjection, preferenceOwner, patchExclusion,
  collectCredentialOwners,
  LOCKED_DESKTOP, LEGACY_SSH_MANAGER,
} from '../../../packages/shell/src/host/ssh-remote/auto-sync/policy.js';

test('infrastructure is locked and known Desktop-only plugins are editable presets', () => {
  assert.equal(pluginGroup('dsh-workspace-shell'), 'locked-desktop');
  assert.deepEqual(LOCKED_DESKTOP, ['dsh-workspace-shell']);
  assert.equal(LEGACY_SSH_MANAGER, '@local/dsh-ssh-remote');
  assert.equal(pluginGroup('@local/dsh-ssh-remote'), 'third-party');
  assert.equal(pluginGroup('dsh-workspace-guest'), 'locked-target');
  assert.equal(pluginGroup('@deepseek-ai/dsh-context'), 'official');
  assert.equal(pluginGroup('dsh-ide-git'), 'third-party');
  assert.deepEqual(defaultWhitelist(), ['dsh-codex-cua', 'dsh-pet', '@xmanrui/dsh-im']);
  assert.deepEqual(normalizeWhitelist(['dsh-pet', 'dsh-pet', 'dsh-workspace-shell', 'dsh-ide-git']), ['dsh-ide-git', 'dsh-pet']);
});

test('strict mirror installs, updates, removes third-party plugins, keeps target plugin state for whitelist and official packages', () => {
  const desktop = {
    dependencies: {
      'dsh-ide-git': '0.42.0', 'dsh-restart-now': '1.6.0', 'dsh-extra-local': 'file:/Users/me/extra.tgz',
      'dsh-workspace-shell': 'file:/tmp/shell.tgz', '@deepseek-ai/dsh-context': '0.94.1',
    },
    bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-ide-git', 'dsh-restart-now', 'dsh-pet', 'dsh-workspace-shell'],
  };
  const target = {
    dependencies: {
      'dsh-restart-now': '1.5.0', 'dsh-stale': '2.0.0', 'dsh-pet': '0.1.0', 'dsh-workspace-guest': 'file:/tmp/guest.tgz',
      '@deepseek-ai/dsh-context': '0.90.0', 'dsh-extra-local': '1.0.0',
    },
    bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-restart-now', 'dsh-stale', 'dsh-pet', 'dsh-workspace-guest', '@deepseek-ai/dsh-context'],
  };
  const plan = planPluginMirror({ desktop, target, whitelist: ['dsh-pet'] });
  assert.deepEqual(plan.install, [
    { name: 'dsh-ide-git', spec: '0.42.0', reason: 'missing' },
    { name: 'dsh-restart-now', spec: '1.6.0', reason: 'update' },
  ]);
  assert.deepEqual(plan.remove, ['dsh-stale']);
  assert.equal(plan.dependencies['dsh-restart-now'], '1.6.0');
  assert.equal(plan.dependencies['dsh-pet'], '0.1.0', 'whitelisted package stays independent');
  assert.equal(plan.dependencies['dsh-workspace-guest'], 'file:/tmp/guest.tgz', 'guest infrastructure is target-owned');
  assert.equal(plan.dependencies['@deepseek-ai/dsh-context'], '0.90.0', 'official package version follows DSH, not Desktop');
  assert.equal(plan.dependencies['dsh-extra-local'], '1.0.0', 'machine-local Desktop package keeps target existing copy');
  assert.equal(plan.bundles.includes('dsh-ide-git'), true);
  assert.equal(plan.bundles.includes('dsh-stale'), false);
  assert.equal(plan.bundles.includes('dsh-workspace-shell'), false);
  assert.equal(plan.bundles.includes('dsh-workspace-guest'), true);
  assert.equal(plan.bundles.includes('dsh-pet'), true);
  assert.ok(plan.exclusions.some((item) => item.target === 'dsh-extra-local' && item.reason === 'local-source'));
});

test('auto-incompatible plugin versions are skipped once and retried when Desktop spec changes', () => {
  const desktop = { dependencies: { 'dsh-break': '1.0.0', 'dsh-ok': '1.0.0' }, bundles: ['dsh-break', 'dsh-ok'] };
  const target = { dependencies: { 'dsh-break': '0.9.0' }, bundles: ['dsh-break'] };
  const skipped = planPluginMirror({ desktop, target, whitelist: [], autoIncompatible: { 'dsh-break': { version: '1.0.0' } } });
  assert.equal(skipped.install.some((item) => item.name === 'dsh-break'), false);
  assert.equal(skipped.dependencies['dsh-break'], '0.9.0');
  assert.equal(skipped.install.some((item) => item.name === 'dsh-ok'), true);
  const retried = planPluginMirror({ desktop, target, whitelist: [], autoIncompatible: { 'dsh-break': { version: '0.9.0' } } });
  assert.equal(retried.install.find((item) => item.name === 'dsh-break')?.reason, 'update');
});

test('remote extra third-party plugin is removed unless whitelisted, while whitelisted plugin config is untouched', () => {
  const desktop = { dependencies: { 'dsh-ok': '1.0.0' }, bundles: ['dsh-ok'] };
  const target = { dependencies: { 'dsh-remote-only': '2.0.0', 'dsh-keep': '1.0.0' }, bundles: ['dsh-remote-only', 'dsh-keep'] };
  const removed = planPluginMirror({ desktop, target, whitelist: [] });
  assert.deepEqual(removed.remove, ['dsh-remote-only', 'dsh-keep']);
  const kept = planPluginMirror({ desktop, target, whitelist: ['dsh-keep'] });
  assert.deepEqual(kept.remove, ['dsh-remote-only']);
  assert.equal(kept.dependencies['dsh-keep'], '1.0.0');
});

test('patch strict mirror overwrites synced entries, removes extras, preserves whitelisted, rejected and machine-specific values', () => {
  const desktopText = `# Desktop patch
- id: ui-theme
  name: dsh-theme
  config:
    mode: dark
- id: desktop-only
  name: dsh-workspace-shell
  config:
    enabled: true
- id: pet-color
  name: dsh-pet
  config:
    color: red
- id: rejected
  name: dsh-rejected
  config:
    value: 1
- id: local-path
  name: dsh-local
  config:
    cwd: /Users/me/work
- id: restarted
  name: dsh-restart-now
  config:
    secret: abc
`;
  const targetText = `- id: ui-theme
  name: dsh-theme
  config:
    mode: light
- id: extra-remote
  name: dsh-extra
  config:
    x: 1
- id: pet-color
  name: dsh-pet
  config:
    color: blue
- id: rejected
  name: dsh-rejected
  config:
    value: 0
- id: local-path
  name: dsh-local
  config:
    cwd: /home/anydev/work
- id: remote-machine
  name: dsh-other
  config:
    dir: /data/anydev/cache
`;
  const plan = planPatchMirror({ desktopText, targetText, whitelist: ['dsh-pet'], rejected: ['rejected'] });
  assert.equal(plan.changed, true);
  assert.match(plan.text, /mode: dark/u);
  assert.doesNotMatch(plan.text, /mode: light/u);
  assert.doesNotMatch(plan.text, /extra-remote/u);
  assert.doesNotMatch(plan.text, /desktop-only/u);
  assert.match(plan.text, /id: pet-color[\s\S]*color: blue/u, 'whitelisted config stays remote');
  assert.match(plan.text, /id: rejected[\s\S]*value: 0/u, 'rejected entry preserves old remote value');
  assert.match(plan.text, /id: local-path[\s\S]*cwd: \/home\/anydev\/work/u, 'machine-specific keeps target value');
  assert.match(plan.text, /id: remote-machine[\s\S]*dir: \/data\/anydev\/cache/u, 'target machine-specific entry preserved');
  assert.ok(plan.exclusions.some((item) => item.field === 'local-path' && item.reason === 'machine-specific'));
  assert.equal(patchExclusion('- id: x\n  name: dsh-x\n  config:\n    command: /usr/local/bin/dsh\n')?.reason, 'machine-specific');
});

test('preference strict mirror projects machine-specific keys, preserves whitelisted plugin files and deletes remote extras', () => {
  const local = {
    'profiles/web/.dsh-open-market-user.json': JSON.stringify({ theme: 'dark', cwd: '/Users/me/work', apiKey: 'secret' }),
    'profiles/web/.dsh-pet-user.json': JSON.stringify({ mood: 'happy' }),
    'storages/dsh-ok/settings.json': JSON.stringify({ enabled: true, nested: { endpoint: '/Users/me/server' } }),
  };
  const remote = {
    'profiles/web/.dsh-open-market-user.json': JSON.stringify({ theme: 'light', cwd: '/home/anydev/work', apiKey: 'remote-secret', extraRemote: true }),
    'profiles/web/.dsh-pet-user.json': JSON.stringify({ mood: 'sad' }),
    'storages/dsh-ok/settings.json': JSON.stringify({ enabled: false, nested: { endpoint: '/opt/anydev/server' } }),
    'storages/dsh-stale/settings.json': JSON.stringify({ x: 1 }),
  };
  const plan = planPreferenceMirror({ local, remote, whitelist: ['dsh-pet'], knownPlugins: ['dsh-open-market', 'dsh-pet', 'dsh-ok'] });
  const market = JSON.parse(plan.writes.find((file) => file.target === 'profiles/web/.dsh-open-market-user.json').text);
  assert.equal(market.theme, 'dark');
  assert.equal(market.cwd, '/home/anydev/work');
  assert.equal(market.apiKey, 'remote-secret');
  assert.equal(Object.hasOwn(market, 'extraRemote'), false);
  const ok = JSON.parse(plan.writes.find((file) => file.target === 'storages/dsh-ok/settings.json').text);
  assert.equal(ok.enabled, true);
  assert.equal(ok.nested.endpoint, '/opt/anydev/server');
  assert.equal(plan.writes.some((file) => file.target === 'profiles/web/.dsh-pet-user.json'), false, 'whitelisted plugin preferences are not touched');
  assert.equal(plan.deletes.includes('profiles/web/.dsh-pet-user.json'), false);
  assert.deepEqual(plan.deletes, ['storages/dsh-stale/settings.json']);
  assert.ok(plan.exclusions.some((item) => item.field.endsWith('cwd') && item.reason === 'machine-specific'));
  assert.ok(plan.exclusions.some((item) => item.field.endsWith('apiKey') && item.reason === 'secret-or-credential'));
  assert.equal(preferenceOwner('storages/dsh-open-market/settings.json'), 'dsh-open-market');
});

test('credentials mirror only sets, updates and deletes Desktop-managed API keys, never unknown remote keys', () => {
  const plan = planCredentialMirror({
    desktop: { DEEPSEEK_API_KEY: 'new', KIMI_API_KEY: 'same' },
    target: { DEEPSEEK_API_KEY: 'old', KIMI_API_KEY: 'same', REMOTE_ONLY_KEY: 'keep' },
    managed: ['DEEPSEEK_API_KEY', 'KIMI_API_KEY', 'REMOVED_FROM_DESKTOP'],
    desktopFingerprints: null, targetFingerprints: null,
  });
  assert.deepEqual(plan.set, [{ ref: 'DEEPSEEK_API_KEY', value: 'new' }]);
  assert.deepEqual(plan.unchanged, ['KIMI_API_KEY']);
  assert.deepEqual(plan.unset, ['REMOVED_FROM_DESKTOP']);
  assert.deepEqual(plan.nextManaged, ['DEEPSEEK_API_KEY', 'KIMI_API_KEY']);
  const fingerprints = planCredentialMirror({
    desktop: { DEEPSEEK_API_KEY: 'new' }, target: {}, managed: ['DEEPSEEK_API_KEY'],
    desktopFingerprints: { DEEPSEEK_API_KEY: 'abc' }, targetFingerprints: { DEEPSEEK_API_KEY: 'abc' },
  });
  assert.deepEqual(fingerprints.set, []);
  assert.deepEqual(fingerprints.unchanged, ['DEEPSEEK_API_KEY']);
  assert.deepEqual(fingerprints.nextFingerprints, { DEEPSEEK_API_KEY: 'abc' });
});

test('target projection combines plugin, patch, preference and credential changes and records exclusions without raw values', () => {
  const projection = buildTargetProjection({
    desktop: {
      dependencies: { 'dsh-ok': '1.0.0' }, bundles: ['dsh-ok'], patchText: '', knownPlugins: ['dsh-ok'],
      preferences: [{ target: 'profiles/web/.dsh-ok-user.json', text: '{"theme":"dark","cwd":"/Users/me/x"}' }],
      credentials: { DEEPSEEK_API_KEY: 'secret-value' },
    },
    target: {
      dependencies: { 'dsh-stale': '1.0.0' }, bundles: [], knownPlugins: ['dsh-stale'], patchText: '',
      preferences: { 'profiles/web/.dsh-ok-user.json': '{"theme":"light","cwd":"/home/anydev/x"}' },
      credentials: {},
    },
    whitelist: [],
    credentialFingerprints: {}, desktopCredentialFingerprints: { DEEPSEEK_API_KEY: 'abc' },
  });
  assert.equal(projection.changed, true);
  assert.deepEqual(projection.plugins.install, [{ name: 'dsh-ok', spec: '1.0.0', reason: 'missing' }]);
  assert.deepEqual(projection.plugins.remove, ['dsh-stale']);
  assert.equal(projection.preferences.writes.length, 1);
  assert.equal(projection.credentials.set.length, 1);
  assert.equal(JSON.stringify(projection.exclusions).includes('secret-value'), false);
  assert.equal(JSON.stringify(projection.exclusions).includes('/Users/me/x'), false);
});

test('official plugin enable state follows Desktop bundles without installing missing official packages', () => {
  const desktop = {
    dependencies: { '@deepseek-ai/dsh-extra': '0.5.0', '@deepseek-ai/dsh-missing': '0.5.0', '@deepseek-ai/dsh-disabled': '0.5.0' },
    bundles: ['@deepseek-ai/dsh-extra'],
  };
  const target = {
    dependencies: { '@deepseek-ai/dsh-extra': '0.4.0', '@deepseek-ai/dsh-disabled': '0.4.0' },
    bundles: ['@deepseek-ai/dsh-extra', '@deepseek-ai/dsh-disabled', '@deepseek-ai/dsh-web-app'],
  };
  const plan = planPluginMirror({ desktop, target, whitelist: [] });
  assert.deepEqual(plan.install, [], 'official packages are never installed or upgraded by Desktop sync');
  assert.deepEqual(plan.remove, []);
  assert.equal(plan.dependencies['@deepseek-ai/dsh-missing'], undefined, 'missing target official package is a platform difference');
  assert.equal(plan.bundles.includes('@deepseek-ai/dsh-extra'), true);
  assert.equal(plan.bundles.includes('@deepseek-ai/dsh-disabled'), false, 'Desktop disabled official bundle removes target enabled copy');
  assert.equal(plan.bundles.includes('@deepseek-ai/dsh-web-app'), true, 'target-only official infrastructure stays');
});

test('whitelisted plugin credentials referenced from its own config or preferences stay out of the global mirror', () => {
  const owners = collectCredentialOwners({
    whitelist: ['dsh-pet', 'dsh-private'],
    owners: { 'pet-entry': 'dsh-pet' },
    knownPlugins: ['dsh-pet', 'dsh-private', 'dsh-ok'],
    patchText: '- id: pet-entry\n  name: dsh-pet\n  config:\n    apiKeyEnv: PET_OWN_API_KEY\n',
    preferences: [{ target: 'profiles/web/.dsh-private-user.json', text: '{"credential":"PRIVATE_PLUGIN_KEY"}' }],
    knownRefs: ['PET_OWN_API_KEY', 'PRIVATE_PLUGIN_KEY', 'DEEPSEEK_API_KEY'],
  });
  assert.deepEqual(owners, { PET_OWN_API_KEY: 'dsh-pet', PRIVATE_PLUGIN_KEY: 'dsh-private' });
  const plan = planCredentialMirror({
    desktop: { PET_OWN_API_KEY: 'pet-secret', PRIVATE_PLUGIN_KEY: 'private-secret', DEEPSEEK_API_KEY: 'global-secret' },
    target: {}, managed: [], ownerOf: (ref) => owners[ref] ?? null, whitelist: ['dsh-pet', 'dsh-private'],
  });
  assert.deepEqual(plan.set.map((item) => item.ref), ['DEEPSEEK_API_KEY']);
  assert.deepEqual(plan.skipped.map((item) => item.ref).sort(), ['PET_OWN_API_KEY', 'PRIVATE_PLUGIN_KEY']);
  assert.deepEqual(plan.nextManaged, ['DEEPSEEK_API_KEY']);
});

test('patch mirror keeps remote-only secret or machine entries and never rewrites equivalent formatted remote files', () => {
  const remoteText = `# Remote header with blank-line spacing

- id: ui-theme
  name: dsh-theme
  config:
    mode: light

- id: remote-secret-entry
  name: dsh-other
  config:
    token: keep-remote-secret

- id: remote-machine-entry
  name: dsh-local
  config:
    cwd: /home/anydev/work

- id: shared-secret-entry
  name: dsh-shared
  config:
    token: keep-remote-sharing-secret

- id: shared-machine-entry
  name: dsh-shared-local
  config:
    cwd: /home/anydev/shared
`;
  const unchanged = planPatchMirror({ desktopText: remoteText, targetText: remoteText, whitelist: [] });
  assert.equal(unchanged.changed, false);
  assert.equal(unchanged.text, remoteText, 'equivalent entries keep remote bytes and blank lines');

  const desktopChanged = `- id: ui-theme
  name: dsh-theme
  config:
    mode: dark
- id: shared-secret-entry
  name: dsh-shared
  config:
    token: desktop-sharing-secret
- id: shared-machine-entry
  name: dsh-shared-local
  config:
    cwd: /Users/me/shared
`;
  const changed = planPatchMirror({ desktopText: desktopChanged, targetText: remoteText, whitelist: [] });
  assert.equal(changed.changed, true);
  assert.match(changed.text, /mode: dark/u);
  assert.match(changed.text, /id: remote-secret-entry[\s\S]*token: keep-remote-secret/u);
  assert.match(changed.text, /id: remote-machine-entry[\s\S]*cwd: \/home\/anydev\/work/u);
  assert.match(changed.text, /id: shared-secret-entry[\s\S]*token: keep-remote-sharing-secret/u, 'same-id remote secret value is preserved');
  assert.match(changed.text, /id: shared-machine-entry[\s\S]*cwd: \/home\/anydev\/shared/u, 'same-id remote machine value is preserved');
  assert.doesNotMatch(changed.text, /desktop-sharing-secret|\/Users\/me\/shared/u);
  assert.ok(changed.exclusions.some((item) => item.field === 'remote-secret-entry' && item.reason === 'secret-or-credential'));
  assert.ok(changed.exclusions.some((item) => item.field === 'remote-machine-entry' && item.reason === 'machine-specific'));
  assert.ok(changed.exclusions.some((item) => item.field === 'shared-secret-entry' && item.reason === 'secret-or-credential'));
  assert.ok(changed.exclusions.some((item) => item.field === 'shared-machine-entry' && item.reason === 'machine-specific'));
});
