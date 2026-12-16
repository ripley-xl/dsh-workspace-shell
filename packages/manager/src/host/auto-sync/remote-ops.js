// Remote Web profile reader and transactional applier for Desktop auto sync.
// Uses only ordinary SSH exec/SFTP and the remote machine's own node/dsh.

import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

import { resolveRemoteHome, interpreterBinDirectory, searchPathPrefix, shellQuote } from '../shell.js';
import { SshRemoteError } from '../ssh/errors.js';
import { parsePatchEntries } from '../remote-config.js';
import { isPreferenceCandidatePath } from './policy.js';

export const TARGET_STATE_SCRIPT = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const home = process.env.HOME;
const dsh = path.join(home, '.dsh');
const profileId = process.argv[1];
const dir = path.join(dsh, 'profiles', profileId);
const out = { manifest: null, patchText: '', preferences: {}, credentials: {}, credentialRefs: [] };
const excluded = /(?:secret|token|grant|credential|password|running|history|cache|discovery|session|ledger)/i;
const stateful = /(?:^|[.-])(?:active|resume|branch|tree|worktree|worktrees|complete|predict|later|installed|board|turkish|untangle|auto-backup|goal|memory|secrets|state)(?:[.-]|$)/i;
const MAX_PREFERENCE_BYTES = 256 * 1024;
try { out.manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')); } catch {}
try { out.patchText = fs.readFileSync(path.join(dir, 'cordis.patch.yml'), 'utf8'); } catch {}
const collect = (base, targetPrefix) => {
  let names = [];
  try { names = fs.readdirSync(base, { withFileTypes: true }); } catch { return; }
  for (const ent of names) {
    if (!ent.isDirectory() || excluded.test(ent.name)) continue;
    let files = [];
    try { files = fs.readdirSync(path.join(base, ent.name), { withFileTypes: true }); } catch { continue; }
    for (const file of files) {
      if (!file.isFile() || !file.name.endsWith('.json') || excluded.test(file.name) || stateful.test(file.name)) continue;
      const target = targetPrefix + '/' + ent.name + '/' + file.name;
      const filePath = path.join(base, ent.name, file.name);
      try {
        const stat = fs.statSync(filePath);
        if (!stat.isFile() || stat.size > MAX_PREFERENCE_BYTES) continue;
        const text = fs.readFileSync(filePath, 'utf8');
        const value = JSON.parse(text);
        if (value && typeof value === 'object' && !Array.isArray(value)
          && ('sessionId' in value || 'pid' in value || 'host' in value)) continue;
        out.preferences[target] = text;
      } catch {}
    }
  }
};
try {
  const files = fs.readdirSync(dir, { withFileTypes: true });
  for (const file of files) {
    if (!file.isFile() || !file.name.startsWith('.dsh-') || !file.name.endsWith('.json') || excluded.test(file.name)) continue;
    try {
      const filePath = path.join(dir, file.name);
      const stat = fs.statSync(filePath);
      if (!stat.isFile() || stat.size > MAX_PREFERENCE_BYTES) continue;
      const text = fs.readFileSync(filePath, 'utf8');
      const value = JSON.parse(text);
      if (value && typeof value === 'object' && !Array.isArray(value)
        && ('sessionId' in value || 'pid' in value || 'host' in value)) continue;
      out.preferences['profiles/' + profileId + '/' + file.name] = text;
    } catch {}
  }
} catch {}
collect(path.join(dsh, 'storages'), 'storages');
let cred = '';
try { cred = fs.readFileSync(path.join(dsh, '.credentials.yaml'), 'utf8'); } catch {}
const lines = cred.split(/\r?\n/u);
let inRefs = false;
for (const line of lines) {
  if (!line.trim() || line.trimStart().startsWith('#')) continue;
  if (!/^\s/u.test(line)) { inRefs = /^refs\s*:\s*$/u.test(line); continue; }
  if (!inRefs) continue;
  const m = /^  ['"]?([A-Za-z_][A-Za-z0-9_]*)['"]?\s*:/u.exec(line);
  if (m) { out.credentialRefs.push(m[1]); out.credentials[m[1]] = true; }
}
process.stdout.write(JSON.stringify(out));
`;

const CREDENTIAL_HELPER = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const [dshPath, credPath] = process.argv.slice(1);
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  const ops = JSON.parse(input || '{}');
  const req = createRequire(fs.realpathSync(dshPath));
  const yaml = req('yaml');
  const dir = path.dirname(credPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const existed = fs.existsSync(credPath);
  const before = existed ? fs.readFileSync(credPath, 'utf8') : 'version: 1\nrefs: {}\nrecords: {}\n';
  const doc = yaml.parseDocument(before);
  let refs = doc.get('refs', true);
  if (!refs || !yaml.isMap(refs)) {
    if (ops.set && ops.set.length) { doc.set('refs', doc.createNode({})); refs = doc.get('refs', true); }
  }
  for (const item of ops.unset || []) if (refs && yaml.isMap(refs)) refs.delete(item);
  for (const item of ops.set || []) if (refs && yaml.isMap(refs)) refs.set(item.ref, item.value);
  const text = String(doc);
  const temp = credPath + '.desktop-sync-' + process.pid + '.tmp';
  try {
    fs.writeFileSync(temp, text, { mode: 0o600 });
    if (existed && ops.backupPath) fs.copyFileSync(credPath, ops.backupPath);
    fs.renameSync(temp, credPath);
    fs.chmodSync(credPath, 0o600);
  } catch (error) {
    try { fs.rmSync(temp, { force: true }); } catch {}
    throw error;
  }
});
`;

function remoteError(code, message, cause) {
  return new SshRemoteError(code, message, cause ? { cause } : undefined);
}

async function run(channel, command, args, options = {}) {
  try {
    return await channel.exec({ command, args, ...options });
  } catch (cause) {
    throw remoteError('REMOTE_SYNC_EXEC_FAILED', 'The remote sync command could not run.', cause);
  }
}

export async function readRemoteTargetState(channel, { profileId = 'web', interpreter, signal } = {}) {
  if (!interpreter?.node) throw remoteError('REMOTE_SYNC_INTERPRETER_UNAVAILABLE', 'No remote node interpreter is available.');
  const result = await run(channel, interpreter.node, ['-e', TARGET_STATE_SCRIPT, profileId], { signal, maxStdoutBytes: 8 * 1024 * 1024 });
  if (result.code !== 0) throw remoteError('REMOTE_SYNC_STATE_FAILED', 'The remote Web profile state could not be read.');
  let parsed;
  try { parsed = JSON.parse(result.stdout); } catch { throw remoteError('REMOTE_SYNC_STATE_FAILED', 'The remote Web profile state was not valid JSON.'); }
  const manifest = parsed.manifest && typeof parsed.manifest === 'object' && !Array.isArray(parsed.manifest) ? parsed.manifest : {};
  const dependencies = manifest.dependencies && typeof manifest.dependencies === 'object' && !Array.isArray(manifest.dependencies) ? manifest.dependencies : {};
  const bundles = Array.isArray(manifest?.dsh?.profile?.bundles) ? manifest.dsh.profile.bundles : [];
  const preferences = {};
  for (const [key, value] of Object.entries(parsed.preferences && typeof parsed.preferences === 'object' ? parsed.preferences : {})) {
    if (!isPreferenceCandidatePath(key) || typeof value !== 'string') continue;
    try {
      const candidate = JSON.parse(value);
      if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)
        && ('sessionId' in candidate || 'pid' in candidate || 'host' in candidate)) continue;
      preferences[key] = value;
    } catch { /* invalid JSON is not a safe preference to mirror or delete */ }
  }
  const credentialRefs = Array.isArray(parsed.credentialRefs) ? parsed.credentialRefs.filter((ref) => typeof ref === 'string') : [];
  return {
    manifest, dependencies, bundles, patchText: typeof parsed.patchText === 'string' ? parsed.patchText : '',
    preferences, credentialRefs, credentials: Object.fromEntries(credentialRefs.map((ref) => [ref, ref])),
    knownPlugins: Object.keys(dependencies).sort(),
  };
}

async function writeLocalTemp(text, stamp, suffix = 'tmp') {
  const file = path.join(os.tmpdir(), `dsh-desktop-sync-${stamp}-${randomUUID()}.${suffix}`);
  await fs.writeFile(file, text, { mode: 0o600 });
  return file;
}

async function uploadAtomic(channel, remote, text, stamp, { signal } = {}) {
  const { dirname } = path.posix;
  const temporary = `${remote}.desktop-sync-${stamp}.tmp`;
  const local = await writeLocalTemp(text, stamp);
  try {
    await run(channel, 'sh', ['-c', `mkdir -p ${shellQuote(dirname(remote))} && chmod 700 ${shellQuote(dirname(remote))}`], { signal });
    await channel.upload(local, temporary, { signal });
    const moved = await run(channel, 'sh', ['-c', `chmod 600 ${shellQuote(temporary)} && mv -f ${shellQuote(temporary)} ${shellQuote(remote)}`], { signal });
    if (moved.code !== 0) throw remoteError('REMOTE_SYNC_WRITE_FAILED', 'The remote file could not be replaced.');
  } finally {
    await fs.unlink(local).catch(() => {});
  }
}

async function backupPath(channel, file, backupDir, label, { signal } = {}) {
  const target = `${backupDir}/${label}`;
  const result = await run(channel, 'sh', ['-c', `mkdir -p ${shellQuote(backupDir)} && chmod 700 ${shellQuote(backupDir)} && if [ -f ${shellQuote(file)} ]; then cp -p ${shellQuote(file)} ${shellQuote(target)}; fi`], { signal });
  if (result.code !== 0) throw remoteError('REMOTE_SYNC_BACKUP_FAILED', 'The remote profile could not be backed up.');
}

async function restorePath(channel, file, backupDir, label, { signal } = {}) {
  const backup = `${backupDir}/${label}`;
  try {
    return await run(channel, 'sh', ['-c', `if [ -f ${shellQuote(backup)} ]; then cp -p ${shellQuote(backup)} ${shellQuote(file)}; else rm -f ${shellQuote(file)}; fi`], { signal });
  } catch { return { code: 1 }; }
}

function stripUnknown(text, unknown) {
  if (!unknown.size) return null;
  const entries = parsePatchEntries(text);
  const kept = entries.filter((entry) => !unknown.has(entry.id));
  if (kept.length === entries.length) return null;
  return `${kept.map((entry) => entry.block.endsWith('\n') ? entry.block : `${entry.block}\n`).join('\n')}`.replace(/\s+$/u, '') + '\n';
}

async function validateProfile(channel, interpreter, profileId, { signal } = {}) {
  const result = await run(channel, interpreter.node, [interpreter.dsh, '--profile', profileId, '--dump-config'], {
    signal, timeoutMs: 120_000, maxStdoutBytes: 8 * 1024 * 1024, maxStderrBytes: 64 * 1024,
  });
  const unknown = new Set();
  for (const match of String(result.stderr ?? '').matchAll(/patch: entry "([^"]+)" not found/gu)) unknown.add(match[1]);
  return { code: result.code, stderr: result.stderr ?? '', unknown };
}

async function remoteInstall(channel, interpreter, profileId, { signal, timeoutMs = 600_000 } = {}) {
  const line = `${searchPathPrefix(interpreterBinDirectory(interpreter.node))}exec ${[interpreter.node, interpreter.dsh, 'plugin', '--profile', profileId, 'install'].map(shellQuote).join(' ')}`;
  const result = await run(channel, 'sh', ['-lc', line], { signal, timeoutMs, maxStdoutBytes: 64 * 1024, maxStderrBytes: 64 * 1024 });
  if (result.code !== 0) throw remoteError('REMOTE_SYNC_INSTALL_FAILED', 'The remote profile packages could not be installed.');
  return result;
}

async function syncCredentialOps(channel, interpreter, home, ops, backupDir, stamp, { signal } = {}) {
  if (!ops.set.length && !ops.unset.length) return null;
  const credPath = `${home}/.dsh/.credentials.yaml`;
  const backup = `${backupDir}/.credentials.yaml`;
  const dshPath = interpreter.dsh;
  const result = await run(channel, interpreter.node, ['-e', CREDENTIAL_HELPER, dshPath, credPath], {
    signal, timeoutMs: 30_000, maxStdoutBytes: 4096, maxStderrBytes: 16 * 1024,
    input: JSON.stringify({ set: ops.set, unset: ops.unset, backupPath: backup }),
  });
  if (result.code !== 0) throw remoteError('REMOTE_SYNC_CREDENTIAL_FAILED', 'The remote credentials could not be updated.');
  return result;
}

export function restartArgvFromCard(card) {
  if (!Array.isArray(card?.argv) || card.argv.length < 2) return null;
  return { node: card.argv[0], dsh: card.argv[1] };
}

/**
 * Applies a pure projection result. Profile files are restored as one
 * transaction when install, validation or restart fails. Credential failure is
 * isolated and reported separately; secret values are sent only on stdin to the
 * remote helper and are never logged or persisted here.
 */
export async function applyRemoteProjection(channel, {
  profileId = 'web', interpreter, targetState, plan, signal, stamp = randomUUID().replaceAll('-', '').slice(0, 12),
  restartHost = async () => {},
} = {}) {
  const home = await resolveRemoteHome(channel, { signal });
  if (!home) throw remoteError('REMOTE_SYNC_STATE_FAILED', 'The remote home directory could not be resolved.');
  const dshHome = `${home}/.dsh`;
  const profileDir = `${dshHome}/profiles/${profileId}`;
  const backupDir = `${profileDir}/.desktop-sync-backups/${stamp}`;
  const manifestPath = `${profileDir}/package.json`;
  const patchPath = `${profileDir}/cordis.patch.yml`;
  const target = plan.plugins;
  const profileChanged = target.manifestChanged || plan.patch.changed || plan.preferences.writes.length > 0 || plan.preferences.deletes.length > 0;
  const result = { ok: true, profileChanged, restarted: false, rejectedConfig: [], droppedConfig: [], rejectedPreferences: [], credentialError: null, backup: `~/.dsh/profiles/${profileId}/.desktop-sync-backups/${stamp}` };
  if (!profileChanged && !plan.credentials.set.length && !plan.credentials.unset.length) return result;

  // Back up every file before the first mutation.
  const backed = [];
  if (profileChanged) {
    for (const [file, label] of [[manifestPath, 'package.json'], [patchPath, 'cordis.patch.yml'], [`${profileDir}/pnpm-lock.yaml`, 'pnpm-lock.yaml'], [`${profileDir}/pnpm-workspace.yaml`, 'pnpm-workspace.yaml']]) {
      await backupPath(channel, file, backupDir, label, { signal }); backed.push([file, label]);
    }
    for (const file of plan.preferences.writes) {
      const remote = `${dshHome}/${file.target}`;
      const label = `pref-${backed.length}`;
      await backupPath(channel, remote, backupDir, label, { signal }); backed.push([remote, label]);
    }
    for (const file of plan.preferences.deletes) {
      const remote = `${dshHome}/${file}`;
      const label = `pref-del-${backed.length}`;
      await backupPath(channel, remote, backupDir, label, { signal }); backed.push([remote, label]);
    }
  }
  const restoreAll = async () => {
    for (const [file, label] of [...backed].reverse()) await restorePath(channel, file, backupDir, label);
    if (target.manifestChanged) {
      try { await remoteInstall(channel, interpreter, profileId, { signal }); } catch { /* rollback reports original failure */ }
    }
  };
  try {
    if (target.manifestChanged) {
      const manifest = structuredClone(targetState.manifest ?? {});
      manifest.dependencies = target.dependencies;
      manifest.dsh = manifest.dsh && typeof manifest.dsh === 'object' && !Array.isArray(manifest.dsh) ? manifest.dsh : {};
      manifest.dsh.profile = manifest.dsh.profile && typeof manifest.dsh.profile === 'object' ? manifest.dsh.profile : {};
      manifest.dsh.profile.bundles = target.bundles;
      await uploadAtomic(channel, manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, stamp, { signal });
      await remoteInstall(channel, interpreter, profileId, { signal });
    }
    if (plan.patch.changed) {
      let candidate = plan.patch.text;
      const dropped = [];
      let accepted = false;
      for (let attempt = 0; attempt < 8; attempt += 1) {
        await uploadAtomic(channel, patchPath, candidate, `${stamp}-p${attempt}`, { signal });
        const checked = await validateProfile(channel, interpreter, profileId, { signal });
        if (checked.code === 0 && checked.unknown.size === 0) { accepted = true; break; }
        if (checked.code === 0 && checked.unknown.size > 0) {
          const next = stripUnknown(candidate, checked.unknown);
          if (next === null) throw remoteError('REMOTE_SYNC_CONFIG_REJECTED', 'The remote Host rejected the merged configuration.');
          dropped.push(...checked.unknown);
          candidate = next;
          continue;
        }
        // Unknown entries can accompany another validation error; remove them then retry.
        const next = checked.unknown.size ? stripUnknown(candidate, checked.unknown) : null;
        if (next !== null) { dropped.push(...checked.unknown); candidate = next; continue; }
        throw remoteError('REMOTE_SYNC_CONFIG_INVALID', 'The remote profile configuration did not validate.');
      }
      if (!accepted) {
        // Every rejected entry was removed but the rest still could not load: restore old patch.
        await restorePath(channel, patchPath, backupDir, 'cordis.patch.yml', { signal });
        throw remoteError('REMOTE_SYNC_CONFIG_REJECTED', 'The remote profile configuration was rejected.');
      }
      result.droppedConfig = [...new Set(dropped)];
      result.rejectedConfig = result.droppedConfig;
    }
    for (const file of plan.preferences.writes) {
      await uploadAtomic(channel, `${dshHome}/${file.target}`, file.text, `${stamp}-r`, { signal });
    }
    for (const file of plan.preferences.deletes) {
      const removed = await run(channel, 'sh', ['-c', `rm -f ${shellQuote(`${dshHome}/${file}`)}`], { signal });
      if (removed.code !== 0) throw remoteError('REMOTE_SYNC_WRITE_FAILED', 'A remote preference file could not be removed.');
    }
    if (profileChanged) {
      await restartHost();
      result.restarted = true;
    }
  } catch (cause) {
    await restoreAll();
    try { await restartHost(); } catch { /* original error wins */ }
    result.ok = false;
    result.error = cause;
    return result;
  }
  // Credentials follow the healthy profile; failure here keeps the plugin work.
  try {
    const credentialBackup = `${profileDir}/.desktop-sync-backups/${stamp}/.credentials.yaml`;
    await backupPath(channel, `${dshHome}/.credentials.yaml`, `${profileDir}/.desktop-sync-backups/${stamp}`, '.credentials.yaml', { signal });
    await syncCredentialOps(channel, interpreter, home, plan.credentials, `${profileDir}/.desktop-sync-backups/${stamp}`, stamp, { signal });
  } catch (error) {
    result.credentialError = error?.code ?? 'REMOTE_SYNC_CREDENTIAL_FAILED';
  }
  return result;
}
