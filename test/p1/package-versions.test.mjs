import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

test('workspace shell, ssh manager and guest share one package version', async () => {
  const names = ['shell', 'manager', 'guest'];
  const manifests = await Promise.all(names.map(async (name) => JSON.parse(
    await readFile(new URL(`../../packages/${name}/package.json`, import.meta.url), 'utf8'),
  )));
  const versions = manifests.map((manifest) => manifest.version);
  assert.equal(versions.every((version) => typeof version === 'string' && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(version)), true);
  assert.equal(new Set(versions).size, 1, `expected one shared version, got ${names.map((name, index) => `${name}=${versions[index]}`).join(', ')}`);
});
