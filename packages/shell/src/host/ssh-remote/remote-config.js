// Profile configuration alignment for a reported (guest-managed) Web Host.
//
// DSH keeps a profile's overrides in `cordis.patch.yml`. Aligning a foreign
// Host means: take the entries this machine's same-name profile declares, and
// append the ones the remote profile does not have yet. Existing remote entries
// are never rewritten — a wrong append is recoverable, a wrong rewrite is not.

import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

import { getLogger } from '../logging.js';
import { resolveRemoteHome, shellQuote } from './shell.js';
import { SshRemoteError } from './ssh/errors.js';

const PROFILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const ENTRY_ID = /^-\s+id:\s*([A-Za-z0-9][A-Za-z0-9._-]{0,127})\s*$/u;
const MAX_PATCH_BYTES = 512 * 1024;
const log = getLogger('ssh-remote.remote-config');

/** Never ship the Desktop's own management entries to a guest profile. */
const NEVER_SYNC_IDS = new Set(['workspace-shell', 'ssh-remote']);

function checkProfile(profileId) {
  if (typeof profileId !== 'string' || !PROFILE.test(profileId)) {
    throw new SshRemoteError('INVALID_REQUEST', 'The profile identifier is not usable.');
  }
  return profileId;
}

/**
 * Splits a patch list into its top-level entries. Text before the first entry
 * (comments) stays out of the blocks.
 * @returns {{id: string, block: string}[]}
 */
export function parsePatchEntries(text) {
  if (typeof text !== 'string' || !text) return [];
  const lines = text.split(/\r?\n/u);
  const entries = [];
  let current = null;
  for (const line of lines) {
    const match = ENTRY_ID.exec(line);
    if (match) {
      if (current) entries.push(current);
      current = { id: match[1], lines: [line] };
      continue;
    }
    if (current) current.lines.push(line);
  }
  if (current) entries.push(current);
  return entries.map((entry) => ({ id: entry.id, block: entry.lines.join('\n').replace(/\s+$/u, '') + '\n' }));
}

/**
 * Values that only make sense on this machine (absolute user paths, local
 * package specs). Pushing them would point the remote at files it does not have
 * — `plugin-manager`'s `pnpmCommand` is the one that bites: it would break the
 * very `dsh plugin` calls a later sync depends on.
 */
const MACHINE_SPECIFIC = /(?:\/Users\/|\/Applications\/|[A-Za-z]:\\|(?:^|\s)(?:file|link):)/mu;

/**
 * What of the local patch could be added to the remote one.
 *
 * `ignore` carries ids this profile's Host already refused (it reports unknown
 * entries and the loader skips them, so the entry can never appear in the remote
 * file). Counting them as pending would keep the row "out of sync" forever.
 *
 * @returns {{append: {id: string, block: string}[], skipped: {id: string, reason: string}[], ignored: string[]}}
 */
export function planPatchSync({ localText, remoteText, ignore } = {}) {
  const remote = new Set(parsePatchEntries(remoteText).map((entry) => entry.id));
  const refused = ignore instanceof Set ? ignore : new Set(Array.isArray(ignore) ? ignore : []);
  const seen = new Set();
  const append = [];
  const skipped = [];
  const ignored = [];
  for (const entry of parsePatchEntries(localText)) {
    if (remote.has(entry.id) || seen.has(entry.id)) continue;
    seen.add(entry.id);
    if (refused.has(entry.id)) { ignored.push(entry.id); continue; }
    if (NEVER_SYNC_IDS.has(entry.id)) { skipped.push({ id: entry.id, reason: 'desktop-only' }); continue; }
    // `- id: x` alone declares nothing. A block with only `config:` or
    // `disabled:` is a real override for a plugin both sides already install,
    // and dropping it was why most Desktop settings never reached a Host.
    if (!/^\s*(?:name|config|disabled|settings):\s*\S/mu.test(entry.block)) continue;
    if (MACHINE_SPECIFIC.test(entry.block)) { skipped.push({ id: entry.id, reason: 'machine-specific' }); continue; }
    append.push(entry);
  }
  return { append, skipped, ignored };
}

/** Entries this machine has and the remote profile does not. */
export function missingPatchEntries({ localText, remoteText } = {}) {
  return planPatchSync({ localText, remoteText }).append;
}

/** Reads this machine's patch for the same-name profile. */
export async function readLocalProfilePatch(home, profileId, { fs: fsImpl = fs } = {}) {
  checkProfile(profileId);
  if (typeof home !== 'string' || !path.isAbsolute(home)) {
    throw new SshRemoteError('INVALID_REQUEST', 'The local DSH home is not usable.');
  }
  const file = path.join(home, 'profiles', profileId, 'cordis.patch.yml');
  try {
    const text = await fsImpl.readFile(file, 'utf8');
    return text.length > MAX_PATCH_BYTES ? '' : text;
  } catch (cause) {
    log.debug('local profile patch is unavailable', {
      event: 'remote-config.local-patch.failed', profileId, error: cause,
    });
    return '';
  }
}

/**
 * Reads this machine's dependency map for a profile. Desktop is the sync
 * source, so this is where the plugin list comes from.
 */
export async function readLocalProfileDependencies(home, profileId, { fs: fsImpl = fs } = {}) {
  checkProfile(profileId);
  if (typeof home !== 'string' || !path.isAbsolute(home)) return null;
  try {
    const manifest = JSON.parse(await fsImpl.readFile(path.join(home, 'profiles', profileId, 'package.json'), 'utf8'));
    const dependencies = manifest?.dependencies;
    return dependencies && typeof dependencies === 'object' && !Array.isArray(dependencies) ? dependencies : null;
  } catch (cause) {
    log.debug('local profile dependencies are unavailable', {
      event: 'remote-config.local-dependencies.failed', profileId, error: cause,
    });
    return null;
  }
}

/** Single-quotes a remote path for `sh -c`. */
const quoteRemote = shellQuote;

/** Reads the remote profile's patch. A missing file reads as empty. */
export async function readRemoteProfilePatch(channel, profileId, { signal } = {}) {
  checkProfile(profileId);
  const result = await channel.exec({
    command: 'sh',
    args: ['-c', `cat "$HOME/.dsh/profiles/${profileId}/cordis.patch.yml" 2>/dev/null || true`],
    signal,
    maxStdoutBytes: MAX_PATCH_BYTES,
  });
  if (result.code !== 0) {
    log.error('failed to read remote profile configuration', {
      event: 'remote-config.remote-patch.failed', profileId, exitCode: result.code,
    });
    throw new SshRemoteError('REMOTE_CONFIG_SYNC_FAILED', 'The remote profile configuration could not be read.');
  }
  return result.stdout;
}

/** The ids of patch entries the Host's loader reported as unknown. */
export function unknownPatchEntries(stderr) {
  const ids = new Set();
  for (const match of String(stderr ?? '').matchAll(/patch: entry "([^"]+)" not found/gu)) ids.add(match[1]);
  return ids;
}

/** Whether a remote file exists. A failed probe reads as "no". */
async function remoteFileExists(channel, file, { signal } = {}) {
  const result = await channel.exec({
    command: 'sh',
    args: ['-c', `test -f ${quoteRemote(file)} && printf yes || printf no`],
    signal,
  }).catch((cause) => {
    log.debug('failed to probe remote configuration file existence', {
      event: 'remote-config.exists-probe.failed', file, error: cause,
    });
    return null;
  });
  return result?.code === 0 && String(result.stdout).trim() === 'yes';
}

/**
 * Appends the missing entries, validating the result with the Host's own
 * loader after the live file was replaced. A rejected merge, an unknown entry
 * and every failure in between restore the profile to exactly what it was:
 * the backup is moved back, or a file that did not exist before is removed.
 * The restore result is reported, never assumed.
 *
 * @returns {Promise<{appended: string[], dropped: string[], backup: string|null, error: string|null, restored?: boolean}>}
 */
export async function appendRemotePatch(channel, {
  argv, profileId, remoteText, entries, signal, stamp = randomUUID().replaceAll('-', '').slice(0, 12),
} = {}) {
  checkProfile(profileId);
  if (!Array.isArray(entries) || entries.length === 0) return { appended: [], dropped: [], backup: null, error: null };
  if (!Array.isArray(argv) || argv.length < 2) {
    throw new SshRemoteError('INVALID_REQUEST', 'The Host card has no usable interpreter.');
  }
  // SFTP never expands $HOME; resolve it once and use absolute paths.
  const home = await resolveRemoteHome(channel, { signal });
  if (!home) {
    throw new SshRemoteError('REMOTE_CONFIG_SYNC_FAILED', 'The remote home directory could not be resolved.');
  }
  const directory = `${home}/.dsh/profiles/${profileId}`;
  const target = `${directory}/cordis.patch.yml`;
  const backup = `${target}.bak-sync-${stamp}`;
  const temporary = `${target}.sync-${stamp}`;
  const base = (remoteText ?? '').replace(/\s+$/u, '');
  const backupName = `~/.dsh/profiles/${profileId}/cordis.patch.yml.bak-sync-${stamp}`;

  // Whether the profile had a patch file decides what "restore" means: moving
  // the backup back, or removing a file that did not exist before.
  const existed = await remoteFileExists(channel, target, { signal });
  if (existed) {
    const backupResult = await channel.exec({ command: 'cp', args: [target, backup], signal });
    if (backupResult.code !== 0) {
      throw new SshRemoteError('REMOTE_CONFIG_BACKUP_FAILED', 'The remote configuration could not be backed up.');
    }
  }
  // The restore runs without the caller's signal: an aborted sync is exactly
  // the case that must not leave an unvalidated file behind.
  const restore = async () => {
    const restored = existed
      ? await channel.exec({ command: 'sh', args: ['-c', `mv -f ${quoteRemote(backup)} ${quoteRemote(target)} 2>/dev/null`], signal: undefined }).catch((cause) => {
        log.error('failed to restore remote profile patch from backup', {
          event: 'remote-config.restore.failed', profileId, target, backup, existed, error: cause,
        });
        return null;
      })
      : await channel.exec({ command: 'sh', args: ['-c', `rm -f ${quoteRemote(target)}`], signal: undefined }).catch((cause) => {
        log.error('failed to remove rejected remote profile patch', {
          event: 'remote-config.restore.failed', profileId, target, existed, error: cause,
        });
        return null;
      });
    if (restored?.code !== 0) {
      log.error('restoring remote profile patch did not succeed', {
        event: 'remote-config.restore.failed', profileId, target, backup, existed,
        exitCode: restored?.code ?? null,
      });
      return false;
    }
    log.info('restored remote profile patch', { event: 'remote-config.restore.completed', profileId, target, existed });
    return true;
  };

  let kept = entries.slice();
  const dropped = [];
  const restoredOutcome = (ok) => ({
    appended: [], dropped, backup: backupName, error: ok
      ? 'the Host rejected the merged configuration'
      : 'the Host rejected the merged configuration and the previous file could not be restored',
    restored: ok,
  });
  let replaced = false;
  try {
    // A `disabled: true` entry only means something where the plugin exists.
    // The Host says so itself ("patch: entry ... not found"), so those entries
    // are dropped and the remainder is written and validated again. `kept`
    // shrinks by at least one entry per round, so the loop converges; the cap
    // is a safety net, not an expected exit.
    for (let attempt = 0; attempt < 8 && kept.length > 0; attempt += 1) {
      const merged = `${base ? `${base}\n` : ''}\n# appended by workspace sync ${new Date().toISOString()}\n${kept.map((entry) => entry.block).join('')}`;
      const local = path.join(os.tmpdir(), `cordis-patch-${stamp}.yml`);
      await fs.writeFile(local, merged, { mode: 0o600 });
      try {
        await channel.upload(local, temporary, { signal });
      } finally {
        await fs.unlink(local).catch((cause) => {
          log.debug('failed to remove temporary remote patch upload file', {
            event: 'remote-config.temp-unlink.failed', local, error: cause,
          });
        });
      }
      const move = await channel.exec({
        command: 'sh', args: ['-c', `mv -f ${quoteRemote(temporary)} ${quoteRemote(target)}`], signal,
      });
      if (move.code !== 0) throw new SshRemoteError('REMOTE_CONFIG_SYNC_FAILED', 'The remote configuration could not be replaced.');
      replaced = true;
      const check = await channel.exec({
        command: argv[0],
        args: [argv[1], '--profile', profileId, '--dump-config'],
        signal,
        timeoutMs: 120_000,
        // The resolved config of a real profile is well past 64 KB.
        maxStdoutBytes: 4 * 1024 * 1024,
      });
      if (check.code !== 0) {
        return restoredOutcome(await restore());
      }
      const unknown = unknownPatchEntries(check.stderr);
      const next = kept.filter((entry) => !unknown.has(entry.id));
      if (next.length === kept.length) {
        return { appended: kept.map((entry) => entry.id), dropped, backup: backupName, error: null };
      }
      dropped.push(...kept.filter((entry) => unknown.has(entry.id)).map((entry) => entry.id));
      kept = next;
    }
    // Every entry was dropped, or the safety cap was hit: the profile goes back
    // to exactly what it had before, and the result never claims an append the
    // file does not contain.
    const restored = await restore();
    if (kept.length === 0) return { appended: [], dropped, backup: backupName, error: null, restored };
    return {
      appended: [], dropped, backup: backupName, restored,
      error: restored
        ? 'the Host kept rejecting the merged configuration'
        : 'the Host kept rejecting the merged configuration and the previous file could not be restored',
    };
  } catch (cause) {
    // The merged file may already be live: whatever went wrong, the profile
    // is put back before the failure surfaces.
    log.error('appending remote profile patch failed', {
      event: 'remote-config.append.failed', profileId, replaced, entries: entries.length, error: cause,
    });
    if (replaced) await restore().catch((restoreError) => {
      log.error('remote profile patch rollback threw', { event: 'remote-config.restore.failed', profileId, error: restoreError });
    });
    throw cause instanceof SshRemoteError ? cause
      : new SshRemoteError('REMOTE_CONFIG_SYNC_FAILED', 'The remote configuration could not be replaced.', { cause });
  }
}
