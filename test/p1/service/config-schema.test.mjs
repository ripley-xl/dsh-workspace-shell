import assert from 'node:assert/strict';
import test from 'node:test';

import {
  collectConfigSchemas, plainConfigSchema, projectConfigWithSchema,
} from '../../../packages/shell/src/host/ssh-remote/auto-sync/config-schema.js';

test('schema projection follows role metadata and nested schema shapes', () => {
  const schema = {
    uid: 10,
    refs: {
      1: { type: 'string', meta: {} },
      2: { type: 'string', meta: { role: 'credential-ref' } },
      3: { type: 'string', meta: { role: 'secret' } },
      4: { type: 'number', meta: {} },
      5: { type: 'boolean', meta: {} },
      6: { type: 'object', meta: {}, dict: { id: 1, name: 1, enabled: 5, apiKeyEnv: 2 } },
      7: { type: 'array', meta: {}, inner: 6 },
      8: { type: 'dict', meta: {}, inner: 5 },
      9: { type: 'string', meta: {} },
      10: { type: 'object', meta: {}, dict: {
        sidebarEntry: 5, apiKeyEnv: 2, apiKey: 3, maxTokens: 4, binary: 9, accounts: 7, modelVisibility: 8,
      } },
    },
  };
  const local = {
    sidebarEntry: false,
    apiKeyEnv: 'DSH_OPENCODE_GO_ACCOUNT_X',
    apiKey: 'local-secret',
    maxTokens: 128,
    binary: '/usr/local/bin/dsh',
    accounts: [{ id: 'a', name: 'dsh', enabled: true, apiKeyEnv: 'DSH_OPENCODE_GO_ACCOUNT_X' }],
    modelVisibility: { good: true, other: false },
    unknownLocal: { token: 'do-not-sync' },
  };
  const remote = {
    sidebarEntry: true,
    apiKeyEnv: 'OLD_REF',
    apiKey: 'remote-secret',
    maxTokens: 64,
    binary: '/home/remote/bin/dsh',
    accounts: [],
    modelVisibility: { good: false },
    unknownRemote: 'keep-remote',
  };
  const result = projectConfigWithSchema(local, remote, schema);
  assert.equal(result.supported, true);
  assert.deepEqual(result.value, {
    sidebarEntry: false,
    apiKeyEnv: 'DSH_OPENCODE_GO_ACCOUNT_X',
    apiKey: 'remote-secret',
    maxTokens: 128,
    binary: '/home/remote/bin/dsh',
    accounts: [{ id: 'a', name: 'dsh', enabled: true, apiKeyEnv: 'DSH_OPENCODE_GO_ACCOUNT_X' }],
    modelVisibility: { good: true, other: false },
    unknownRemote: 'keep-remote',
  });
  assert.ok(result.exclusions.some((item) => item.path === 'apiKey' && item.reason === 'secret-or-credential'));
  assert.ok(result.exclusions.some((item) => item.path === 'binary' && item.reason === 'machine-specific'));
  assert.ok(result.exclusions.some((item) => item.path === 'unknownLocal' && item.reason === 'unsupported-config-field'));
  assert.equal(JSON.stringify(result).includes('local-secret'), false);
  assert.equal(JSON.stringify(result).includes('/usr/local/bin'), false);
});

test('schema projection removes fields no longer declared by the local Config', () => {
  const schema = { type: 'object', meta: {}, dict: { kept: { type: 'string', meta: {} }, removed: { type: 'string', meta: {} } } };
  const result = projectConfigWithSchema({ kept: 'new' }, { kept: 'old', removed: 'old-remote' }, schema);
  assert.deepEqual(result.value, { kept: 'new' });
});

test('missing or invalid schema is reported unsupported rather than guessed', () => {
  assert.equal(projectConfigWithSchema({ a: 1 }, {}, null).supported, false);
  assert.equal(projectConfigWithSchema({ a: 1 }, {}, {}).supported, false);
});

test('collectConfigSchemas reads runtime Config exports and falls back to settings descriptors', () => {
  const runtimeSchema = { toJSON: () => ({ type: 'object', meta: {}, dict: { enabled: { type: 'boolean', meta: {} } } }) };
  const collected = collectConfigSchemas({
    configEditor: { entries: () => [{ options: { id: 'from-runtime' }, fiber: { runtime: { Config: runtimeSchema } } }] },
    settings: { describe: () => [
      { ns: 'from-runtime', schema: { type: 'object', meta: {}, dict: { ignored: { type: 'string' } } } },
      { ns: 'from-settings', schema: { type: 'object', meta: {}, dict: { mode: { type: 'string', meta: {} } } } },
    ] },
  });
  assert.deepEqual(Object.keys(collected).sort(), ['from-runtime', 'from-settings']);
  assert.deepEqual(Object.keys(collected['from-runtime'].dict), ['enabled']);
  assert.deepEqual(Object.keys(collected['from-settings'].dict), ['mode']);
  assert.equal(plainConfigSchema('{"type":"object"}')?.type, 'object');
});
