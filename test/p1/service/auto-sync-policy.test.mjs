import assert from 'node:assert/strict';
import test from 'node:test';

import {
  defaultWhitelist, normalizeWhitelist, pluginGroup, planPluginMirror, planPatchMirror,
  planCredentialMirror, buildTargetProjection, collectCredentialOwners,
  LOCKED_DESKTOP, LEGACY_SSH_MANAGER,
} from '../../../packages/shell/src/host/ssh-remote/auto-sync/policy.js';

const field = (type, role) => ({ type, meta: role ? { role } : {} });
const object = (dict) => ({ type: 'object', meta: {}, dict });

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
  assert.equal(plan.dependencies['dsh-pet'], '0.1.0');
  assert.equal(plan.dependencies['dsh-workspace-guest'], 'file:/tmp/guest.tgz');
  assert.equal(plan.dependencies['@deepseek-ai/dsh-context'], '0.90.0');
  assert.equal(plan.dependencies['dsh-extra-local'], '1.0.0');
  assert.ok(plan.exclusions.some((item) => item.target === 'dsh-extra-local' && item.reason === 'local-source'));
});

test('auto-incompatible plugin versions are skipped once and retried when Desktop spec changes', () => {
  const desktop = { dependencies: { 'dsh-break': '1.0.0', 'dsh-ok': '1.0.0' }, bundles: ['dsh-break', 'dsh-ok'] };
  const target = { dependencies: { 'dsh-break': '0.9.0' }, bundles: ['dsh-break'] };
  const skipped = planPluginMirror({ desktop, target, whitelist: [], autoIncompatible: { 'dsh-break': { version: '1.0.0' } } });
  assert.equal(skipped.install.some((item) => item.name === 'dsh-break'), false);
  assert.equal(skipped.dependencies['dsh-break'], '0.9.0');
  assert.equal(skipped.install.some((item) => item.name === 'dsh-ok'), true);
  const retried = planPluginMirror({ desktop: { ...desktop, dependencies: { ...desktop.dependencies, 'dsh-break': '1.1.0' } }, target, whitelist: [], autoIncompatible: { 'dsh-break': { version: '1.0.0' } } });
  assert.equal(retried.install.some((item) => item.name === 'dsh-break'), true);
});

test('patch mirror applies only schema-backed Config entries and preserves per-field remote values', () => {
  const schemas = {
    'ui-theme': object({ mode: field('string'), color: field('string') }),
    'pet-color': object({ color: field('string') }),
    rejected: object({ value: field('number') }),
    'local-path': object({ cwd: field('string'), note: field('string') }),
    'secret-entry': object({ secret: field('string', 'secret'), visible: field('string') }),
    'extra-remote': object({ x: field('number') }),
    'remote-secret-entry': object({ token: field('string', 'secret') }),
    'remote-machine-entry': object({ cwd: field('string') }),
    'remote-unknown': object({ whatever: field('string') }),
  };
  const desktopText = `# Desktop header
- id: ui-theme
  name: dsh-theme
  config:
    mode: dark
    color: red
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
    note: desktop-note
- id: secret-entry
  name: dsh-secret
  config:
    secret: desktop-secret
    visible: desktop-visible
- id: unknown-entry
  name: dsh-unknown
  config:
    anything: desktop-value
`;
  const targetText = `- id: ui-theme
  name: dsh-theme
  config:
    mode: light
    color: blue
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
    note: old-note
- id: secret-entry
  name: dsh-secret
  config:
    secret: remote-secret
    visible: old-visible
- id: unknown-entry
  name: dsh-unknown
  config:
    anything: old-remote-value
- id: remote-secret-entry
  name: dsh-other-secret
  config:
    token: keep-remote-secret
- id: remote-machine-entry
  name: dsh-other-local
  config:
    cwd: /home/anydev/only
`;
  const plan = planPatchMirror({ desktopText, targetText, whitelist: ['dsh-pet'], rejected: ['rejected'], configSchemas: schemas });
  assert.equal(plan.changed, true);
  assert.match(plan.text, /id: ui-theme[\s\S]*mode: dark[\s\S]*color: red/u);
  assert.doesNotMatch(plan.text, /extra-remote/u);
  assert.match(plan.text, /id: pet-color[\s\S]*color: blue/u, 'whitelisted config stays remote');
  assert.match(plan.text, /id: rejected[\s\S]*value: 0/u, 'rejected entry preserves old remote value');
  assert.match(plan.text, /id: local-path[\s\S]*cwd: \/home\/anydev\/work[\s\S]*note: desktop-note/u);
  assert.match(plan.text, /id: secret-entry[\s\S]*secret: remote-secret[\s\S]*visible: desktop-visible/u);
  assert.match(plan.text, /id: unknown-entry[\s\S]*anything: old-remote-value/u, 'no schema leaves remote untouched');
  assert.doesNotMatch(plan.text, /id: extra-remote/u, 'remote-only ordinary entry with a schema is removed');
  assert.ok(plan.removed.includes('extra-remote'));
  assert.match(plan.text, /id: remote-secret-entry[\s\S]*token: keep-remote-secret/u);
  assert.match(plan.text, /id: remote-machine-entry[\s\S]*cwd: \/home\/anydev\/only/u);
  assert.ok(plan.exclusions.some((item) => item.field === 'local-path.cwd' && item.reason === 'machine-specific'));
  assert.ok(plan.exclusions.some((item) => item.field === 'local-path.note' && item.reason === 'machine-specific') === false);
  assert.ok(plan.exclusions.some((item) => item.field === 'secret-entry.secret' && item.reason === 'secret-or-credential'));
  assert.ok(plan.exclusions.some((item) => item.field === 'unknown-entry' && item.reason === 'unsupported-config-schema'));
});

test('OpenCode Go config syncs credential references and account list while keeping role-secret fields remote', () => {
  const opencodeSchema = object({
    sidebarEntry: field('boolean'),
    showSidebarQuota: field('boolean'),
    maxTokens: field('number'),
    apiKeyEnv: field('string', 'credential-ref'),
    accounts: {
      type: 'array', meta: {}, inner: object({
        id: field('string'), name: field('string'), enabled: field('boolean'), apiKeyEnv: field('string', 'credential-ref'),
      }),
    },
  });
  const desktopText = `- id: opencode-go
  name: dsh-opencode-go
  config:
    sidebarEntry: false
    showSidebarQuota: false
    maxTokens: 128
    accounts:
      - id: 49f4b9d0adf1c251ab9753925ec928b7
        name: dsh
        enabled: true
        apiKeyEnv: DSH_OPENCODE_GO_ACCOUNT_49F4B9D0ADF1C251AB9753925EC928B7
    apiKeyEnv: DSH_OPENCODE_GO_ACCOUNT_49F4B9D0ADF1C251AB9753925EC928B7
`;
  const targetText = `- id: opencode-go
  name: dsh-opencode-go
  config:
    sidebarEntry: false
    showSidebarQuota: false
    maxTokens: 64
    apiKey: keep-remote-api-key
`;
  const plan = planPatchMirror({ desktopText, targetText, whitelist: [], configSchemas: { 'opencode-go': opencodeSchema } });
  assert.equal(plan.changed, true);
  assert.match(plan.text, /accounts:/u);
  assert.match(plan.text, /apiKeyEnv: DSH_OPENCODE_GO_ACCOUNT_49F4B9D0ADF1C251AB9753925EC928B7/u);
  assert.match(plan.text, /maxTokens: 128/u);
  assert.match(plan.text, /apiKey: keep-remote-api-key/u, 'undeclared remote-only field is preserved');
  assert.equal(plan.exclusions.some((item) => item.reason === 'secret-or-credential'), false);
  assert.equal(plan.exclusions.some((item) => item.reason === 'machine-specific'), false);
});

test('patch mirror preserves remote raw bytes when entries are semantically unchanged', () => {
  const schemas = { theme: object({ mode: field('string') }) };
  const text = '# keep header\n\n- id: theme\n  name: dsh-theme\n  config:\n    mode:  light   # remote format\n';
  const unchanged = planPatchMirror({ desktopText: '- id: theme\n  name: dsh-theme\n  config:\n    mode: light\n', targetText: text, whitelist: [], configSchemas: schemas });
  assert.equal(unchanged.changed, false);
  assert.equal(unchanged.text, text);
});

test('credentials mirror only sets, updates and deletes Desktop-managed API keys, never unknown remote keys', () => {
  const plan = planCredentialMirror({
    desktop: { DEEPSEEK_API_KEY: 'new', OPENCODE_API_KEY: 'same', NEW_KEY: 'added' },
    target: { DEEPSEEK_API_KEY: 'old', OPENCODE_API_KEY: 'same', REMOTE_ONLY: 'keep' },
    managed: ['DEEPSEEK_API_KEY', 'OPENCODE_API_KEY', 'REMOVED_KEY'],
  });
  assert.deepEqual(plan.set.map((item) => item.ref).sort(), ['DEEPSEEK_API_KEY', 'NEW_KEY']);
  assert.deepEqual(plan.unset, ['REMOVED_KEY']);
  assert.equal(plan.nextManaged.includes('REMOTE_ONLY'), false);
  assert.ok(plan.unchanged.includes('OPENCODE_API_KEY'));
});

test('target projection combines plugin, schema-backed config and credential changes without preferences', () => {
  const desktop = {
    dependencies: { 'dsh-ok': '1.0.0' }, bundles: ['@deepseek-ai/dsh-web-app', 'dsh-ok'],
    patchText: '- id: theme\n  name: dsh-theme\n  config:\n    mode: dark\n',
    preferences: [{ target: 'storages/dsh-ok/settings.json', text: '{"enabled":true}' }],
    credentials: { DEEPSEEK_API_KEY: 'secret-value' }, knownPlugins: ['dsh-ok', 'dsh-stale'],
  };
  const target = {
    dependencies: { 'dsh-stale': '1.0.0' }, bundles: ['@deepseek-ai/dsh-web-app', 'dsh-stale'],
    patchText: '- id: theme\n  name: dsh-theme\n  config:\n    mode: light\n',
    preferences: { 'storages/dsh-ok/settings.json': '{"enabled":false}' },
    credentials: {}, knownPlugins: ['dsh-stale'],
  };
  const projection = buildTargetProjection({
    desktop, target, whitelist: [], configSchemas: { theme: object({ mode: field('string') }) },
  });
  assert.equal(projection.changed, true);
  assert.deepEqual(projection.plugins.install, [{ name: 'dsh-ok', spec: '1.0.0', reason: 'missing' }]);
  assert.deepEqual(projection.plugins.remove, ['dsh-stale']);
  assert.equal(projection.patch.changed, true);
  assert.match(projection.patch.text, /mode: dark/u);
  assert.deepEqual(projection.preferences, { writes: [], unchanged: [], deletes: [], exclusions: [] });
  assert.deepEqual(projection.credentials.set.map((item) => item.ref), ['DEEPSEEK_API_KEY']);
  assert.equal(JSON.stringify(projection.exclusions).includes('secret-value'), false);
});

test('whitelisted plugin credentials referenced from its own config stay out of the global mirror', () => {
  const owners = collectCredentialOwners({
    whitelist: ['dsh-pet'],
    owners: { 'pet-entry': 'dsh-pet' },
    knownPlugins: ['dsh-pet', 'dsh-ok'],
    patchText: '- id: pet-entry\n  name: dsh-pet\n  config:\n    apiKeyEnv: PET_OWN_API_KEY\n',
    knownRefs: ['PET_OWN_API_KEY', 'DEEPSEEK_API_KEY'],
  });
  assert.deepEqual(owners, { PET_OWN_API_KEY: 'dsh-pet' });
  const plan = planCredentialMirror({
    desktop: { PET_OWN_API_KEY: 'pet-secret', DEEPSEEK_API_KEY: 'global-secret' },
    target: {}, managed: ['OLD_KEY'], ownerOf: (ref) => owners[ref] ?? null, whitelist: ['dsh-pet'],
  });
  assert.deepEqual(plan.set.map((item) => item.ref), ['DEEPSEEK_API_KEY']);
  assert.deepEqual(plan.skipped.map((item) => item.ref), ['PET_OWN_API_KEY']);
  assert.deepEqual(plan.unset, ['OLD_KEY']);
  assert.deepEqual(plan.nextManaged, ['DEEPSEEK_API_KEY']);
});
