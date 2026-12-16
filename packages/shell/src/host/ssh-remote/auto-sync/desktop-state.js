// Reads Desktop's managed state. Secret values are separated from the public
// state and never persisted by the sync store.

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

import { planPreferenceSync } from '../remote-state.js';

const PROFILE = 'desktop';
const TARGET_PROFILE = 'web';

function digest(value) {
  return createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
}

/** Names in the managed local credentials document; values are never read here. */
export function credentialRefNames(text) {
  const names = [];
  const lines = String(text ?? '').split(/\r?\n/u);
  let inRefs = false;
  for (const line of lines) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    if (!/^\s/u.test(line)) {
      inRefs = /^refs\s*:\s*$/u.test(line);
      continue;
    }
    if (!inRefs) continue;
    const match = /^  ([A-Za-z_][A-Za-z0-9_]*|['"][A-Za-z_][A-Za-z0-9_]*['"])\s*:/u.exec(line);
    if (match) names.push(match[1].replace(/^['"]|['"]$/gu, ''));
  }
  return [...new Set(names)];
}

export async function readDesktopState({ home, credentials = null, fsImpl = fs, extraOwners = {} } = {}) {
  if (typeof home !== 'string' || !path.isAbsolute(home)) throw new TypeError('Desktop state needs an absolute DSH home.');
  const profileDir = path.join(home, 'profiles', PROFILE);
  let manifest = {};
  try {
    manifest = JSON.parse(await fsImpl.readFile(path.join(profileDir, 'package.json'), 'utf8'));
  } catch { manifest = {}; }
  const dependencies = manifest?.dependencies && typeof manifest.dependencies === 'object' && !Array.isArray(manifest.dependencies)
    ? { ...manifest.dependencies } : {};
  const bundles = Array.isArray(manifest?.dsh?.profile?.bundles) ? [...manifest.dsh.profile.bundles] : [];
  let patchText = '';
  try { patchText = await fsImpl.readFile(path.join(profileDir, 'cordis.patch.yml'), 'utf8'); } catch { patchText = ''; }
  const preferences = (await planPreferenceSync({ home, profileId: PROFILE, targetProfileId: TARGET_PROFILE, fsImpl })).files
    .map((file) => ({ target: file.target, text: file.text }));
  const knownPlugins = Object.keys(dependencies).sort();

  let refNames = [];
  try { refNames = credentialRefNames(await fsImpl.readFile(path.join(home, '.credentials.yaml'), 'utf8')); } catch { refNames = []; }
  const secrets = {};
  if (credentials && typeof credentials.resolve === 'function') {
    for (const ref of refNames) {
      try {
        const resolved = await credentials.resolve(ref);
        if (resolved && typeof resolved.value === 'string' && resolved.value.length > 0) secrets[ref] = resolved.value;
      } catch { /* an unreadable single secret never blocks other settings */ }
    }
  }
  const publicState = { dependencies, bundles, patchText, preferences, owners: { ...extraOwners }, knownPlugins };
  const publicFingerprint = digest(publicState);
  const credentialFingerprint = digest(Object.entries(secrets).sort(([a], [b]) => a.localeCompare(b)));
  return { ...publicState, credentials: secrets, credentialRefs: Object.keys(secrets), publicFingerprint, credentialFingerprint, fingerprint: digest({ publicFingerprint, credentialFingerprint }) };
}

export function credentialOwner(owners, ref) {
  if (!owners || typeof owners !== 'object') return null;
  return typeof owners[ref] === 'string' ? owners[ref] : null;
}

export { digest };
