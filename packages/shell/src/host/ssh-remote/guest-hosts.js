// Starting and adopting a Guest Web Host over plain SSH: no bundled runtime,
// no controller. The remote machine's own `node` + `dsh` run the Host and its
// card is how we find it again.

import { SshRemoteError } from './ssh/errors.js';
import { getLogger } from '../logging.js';
import { detachedCommandLine, filterLivePids, readRemoteHostCards } from './remote-hosts.js';
import { interpreterBinDirectory, resolveRemoteHome, searchPathPrefix, shellQuote } from './shell.js';
import { installRemotePlugin } from './sync-plan.js';
import { prepareLocalGuestArchive } from './local-guest.js';

const PROFILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const VERSION = /^[vV]?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/u;
const NPM_PACKAGE = '@deepseek-ai/dsh';
const GUEST_PACKAGE = 'dsh-workspace-guest';
const INSTALL_TIMEOUT_MS = 600_000;
const log = getLogger('ssh-remote.guest-hosts');

function checkProfile(profileId) {
  if (typeof profileId !== 'string' || !PROFILE.test(profileId)) {
    throw new SshRemoteError('INVALID_REQUEST', 'The profile identifier is not usable.');
  }
  return profileId;
}

/** A normalized exact DSH version, accepting an optional leading `v`. */
export function normalizeDshVersion(value) {
  if (typeof value !== 'string') return null;
  const match = VERSION.exec(value.trim());
  return match ? match[1] : null;
}

/**
 * The interpreter a running Host card was started with. Cards carry the
 * absolute node and dsh paths as their first two argv entries.
 */
export function interpreterFromCard(card) {
  if (!Array.isArray(card?.argv) || card.argv.length < 2) return null;
  const [node, dsh] = card.argv;
  const usable = (value) => typeof value === 'string' && value.startsWith('/') && !/[\0\r\n]/u.test(value);
  if (!usable(node) || !usable(dsh)) return null;
  return { node, dsh, version: null, argv: [node, dsh] };
}

/** Runs `<node> <dsh> --version` and returns the exact version or null. */
export async function probeGuestDshVersion(channel, interpreter, { signal, timeoutMs = 15_000 } = {}) {
  if (!interpreter?.node || !interpreter?.dsh) return null;
  let versionRun;
  try {
    versionRun = await channel.exec({
      command: interpreter.node,
      args: [interpreter.dsh, '--version'],
      signal,
      timeoutMs,
      maxStdoutBytes: 4096,
    });
  } catch (cause) {
    log.debug('failed to execute remote dsh version probe', {
      event: 'guest-hosts.dsh-version-probe.failed', node: interpreter.node, error: cause,
    });
    return null;
  }
  if (versionRun?.code !== 0) return null;
  return normalizeDshVersion(String(versionRun.stdout ?? '').trim().split('\n')[0]?.trim() ?? '');
}

/**
 * Finds the interpreter a Host can be started with, preferring the exact
 * command line a running Host on this machine already used (that one is known
 * to work, including the Node it was started with).
 * @returns {Promise<{node: string, dsh: string, version: string|null, argv: string[]}|null>}
 */
export async function resolveGuestInterpreter(channel, { profileId, signal } = {}) {
  checkProfile(profileId);
  const { hosts } = await readRemoteHostCards(channel, { signal });
  const known = hosts.filter((card) => card.profileId === profileId && Array.isArray(card.argv) && card.argv.length >= 2)
    .sort((left, right) => Date.parse(right.startedAt) - Date.parse(left.startedAt))[0];
  let node = known?.argv[0] ?? null;
  let dsh = known?.argv[1] ?? null;
  if (!node || !dsh) {
    const found = await channel.exec({
      command: 'sh',
      args: ['-lc', 'printf "%s\\n" "$(command -v node)" "$(command -v dsh)"'],
      signal,
    });
    if (found.code !== 0) return null;
    const [foundNode, foundDsh] = String(found.stdout).trim().split('\n');
    node = node ?? (foundNode || null);
    dsh = dsh ?? (foundDsh || null);
  }
  if (!node || !dsh) return null;
  const interpreter = { node, dsh, version: null, argv: [node, dsh] };
  interpreter.version = await probeGuestDshVersion(channel, interpreter, { signal });
  return interpreter;
}

/**
 * Installs the exact local DSH version into the same npm prefix that owns the
 * remote `dsh` executable, so every later Host launch uses the aligned CLI.
 * The version is validated as semver before it reaches the remote shell.
 */
export async function installGuestDsh(channel, { interpreter, version }, { signal, timeoutMs = INSTALL_TIMEOUT_MS } = {}) {
  const target = normalizeDshVersion(version);
  const binDirectory = interpreterBinDirectory(interpreter?.node);
  const dsh = interpreter?.dsh;
  const prefixMatch = typeof dsh === 'string' ? /^(\/.+)\/bin\/dsh$/u.exec(dsh) : null;
  if (!target || !binDirectory || typeof dsh !== 'string' || !dsh.startsWith('/')
    || /[\0\r\n]/u.test(dsh) || (prefixMatch && /[\0\r\n]/u.test(prefixMatch[1]))) {
    throw new SshRemoteError('REMOTE_DSH_ALIGN_FAILED', 'The remote DSH installation cannot be aligned automatically.');
  }
  const args = ['install', '--global', ...(prefixMatch ? ['--prefix', prefixMatch[1]] : []), '--no-audit', '--no-fund', `${NPM_PACKAGE}@${target}`];
  const line = `${searchPathPrefix(binDirectory)}exec npm ${args.map(shellQuote).join(' ')}`;
  let result;
  try {
    result = await channel.exec({
      command: 'sh', args: ['-lc', line], signal, timeoutMs,
      maxStdoutBytes: 256 * 1024, maxStderrBytes: 256 * 1024,
    });
  } catch (cause) {
    if (cause?.code === 'OPERATION_CANCELLED' || signal?.aborted) throw cause;
    log.error('remote DSH install command failed', {
      event: 'guest-hosts.dsh-install.failed', version: target, error: cause,
    });
    throw new SshRemoteError('REMOTE_DSH_ALIGN_FAILED', 'The remote DSH installation could not be aligned.');
  }
  if (result?.code !== 0) {
    log.error('remote DSH install command exited with failure', {
      event: 'guest-hosts.dsh-install.failed', version: target, exitCode: result?.code ?? null,
      stderr: typeof result?.stderr === 'string' ? result.stderr.slice(-2048) : undefined,
    });
    throw new SshRemoteError('REMOTE_DSH_ALIGN_FAILED', 'The remote DSH installation could not be aligned.');
  }
  return { ok: true, version: target };
}

/**
 * Ensures the remote CLI version equals the local target when the local
 * version is known. Newer or older remote versions are both replaced with
 * the exact local version, like a remote client installing its matching
 * server. Returns the original interpreter when no reliable target exists.
 */
export async function ensureGuestDshVersion(channel, { interpreter, localVersion }, { signal, timeoutMs, onProgress } = {}) {
  const target = normalizeDshVersion(localVersion);
  if (!target || !interpreter?.node || !interpreter?.dsh) {
    return { interpreter, version: interpreter?.version ?? null, target, aligned: false };
  }
  const current = interpreter.version ?? await probeGuestDshVersion(channel, interpreter, { signal });
  if (current === target) return { interpreter: { ...interpreter, version: target }, version: target, target, aligned: false };
  if (typeof onProgress === 'function') onProgress({ phase: 'installing', fromVersion: current, toVersion: target });
  await installGuestDsh(channel, { interpreter, version: target }, { signal, timeoutMs });
  const verified = await probeGuestDshVersion(channel, interpreter, { signal });
  if (verified !== target) {
    throw new SshRemoteError('REMOTE_DSH_ALIGN_FAILED', 'The remote DSH version did not match after installation.');
  }
  return { interpreter: { ...interpreter, version: target }, version: target, target, aligned: true, previousVersion: current };
}

/** Reads the installed Guest component version from a remote profile. */
export async function readRemoteGuestVersion(channel, profileId, { signal } = {}) {
  checkProfile(profileId);
  const result = await channel.exec({
    command: 'sh',
    args: ['-c', `cat "$HOME/.dsh/profiles/${profileId}/node_modules/${GUEST_PACKAGE}/package.json" 2>/dev/null || true`],
    signal,
    maxStdoutBytes: 64 * 1024,
  }).catch((cause) => {
    log.debug('failed to read remote Guest package version', {
      event: 'guest-hosts.guest-version-read.failed', profileId, error: cause,
    });
    return null;
  });
  if (!result || result.code !== 0) return null;
  try {
    const manifest = JSON.parse(String(result.stdout ?? '').trim() || 'null');
    return normalizeDshVersion(manifest?.version);
  } catch (cause) {
    log.debug('remote Guest package manifest is not valid JSON', {
      event: 'guest-hosts.guest-version-read.invalid', profileId, error: cause,
    });
    return null;
  }
}

/**
 * Aligns the remote Guest component to the local Shell version by uploading
 * the local Guest tarball and installing it as the remote profile's
 * `dsh-workspace-guest` dependency. Only the Guest package is installed on a
 * remote machine; the full Shell is never copied there.
 */
export async function ensureRemoteGuestVersion(channel, { interpreter, profileId, targetVersion, source }, { signal, timeoutMs, onProgress } = {}) {
  const target = normalizeDshVersion(targetVersion);
  if (!target || !interpreter?.node || !interpreter?.dsh) return { version: null, aligned: false };
  const installed = await readRemoteGuestVersion(channel, profileId, { signal });
  if (installed === target) return { version: target, aligned: false };
  const prepared = prepareLocalGuestArchive(source);
  if (!prepared || normalizeDshVersion(prepared.version) !== target) {
    throw new SshRemoteError('REMOTE_GUEST_ALIGN_FAILED', 'The local Guest package for this Shell version is unavailable.');
  }
  try {
    if (typeof onProgress === 'function') onProgress({ phase: 'installing_guest', fromVersion: installed, toVersion: target });
    const remoteHome = await resolveRemoteHome(channel, { signal });
    if (!remoteHome) throw new SshRemoteError('REMOTE_GUEST_ALIGN_FAILED', 'The remote home directory is unavailable.');
    const remoteDir = `${remoteHome}/.dsh/workspace-shell/guest-packages`;
    const remoteArchive = `${remoteDir}/${GUEST_PACKAGE}-${target}.tgz`;
    const made = await channel.exec({ command: 'mkdir', args: ['-p', remoteDir], signal }).catch((cause) => ({ code: 1, error: cause }));
    if (made?.code !== 0) {
      log.error('failed to create remote Guest package directory', {
        event: 'guest-hosts.guest-dir.failed', profileId, remoteDir, error: made?.error,
      });
      throw new SshRemoteError('REMOTE_GUEST_ALIGN_FAILED', 'The remote Guest package directory could not be created.');
    }
    await channel.upload(prepared.archive, remoteArchive, { signal }).catch((cause) => {
      log.error('failed to upload remote Guest package', {
        event: 'guest-hosts.guest-upload.failed', profileId, targetVersion: target, remoteArchive, error: cause,
      });
      throw new SshRemoteError('REMOTE_GUEST_ALIGN_FAILED', 'The Guest package could not be uploaded to the remote machine.');
    });
    const result = await installRemotePlugin(channel, {
      argv: [interpreter.node, interpreter.dsh], profileId, spec: `file:${remoteArchive}`,
    }, { signal, timeoutMs }).catch((cause) => {
      log.error('remote Guest package install failed', {
        event: 'guest-hosts.guest-install.failed', profileId, targetVersion: target, error: cause,
      });
      return { ok: false };
    });
    if (result?.ok !== true) {
      log.error('remote Guest package install did not succeed', {
        event: 'guest-hosts.guest-install.failed', profileId, targetVersion: target, resultCode: result?.code ?? null,
      });
      throw new SshRemoteError('REMOTE_GUEST_ALIGN_FAILED', 'The remote Guest component could not be installed.');
    }
    const verified = await readRemoteGuestVersion(channel, profileId, { signal });
    if (verified !== target) {
      log.error('remote Guest version did not match after install', {
        event: 'guest-hosts.guest-verify.failed', profileId, targetVersion: target, installedVersion: verified,
      });
      throw new SshRemoteError('REMOTE_GUEST_ALIGN_FAILED', 'The remote Guest version did not match after installation.');
    }
    log.info('remote Guest component installed', {
      event: 'guest-hosts.guest-installed', profileId, previousVersion: installed ?? undefined, version: target,
    });
    return { version: target, aligned: true, previousVersion: installed, spec: `file:${remoteArchive}` };
  } finally {
    prepared.cleanup();
  }
}

/** Starts a Host detached; it publishes its card when the Web server is up. */
export async function startGuestHost(channel, { interpreter, profileId, workspace }, { signal } = {}) {
  checkProfile(profileId);
  if (!interpreter?.node || !interpreter?.dsh) throw new SshRemoteError('INVALID_REQUEST', 'No remote dsh was found.');
  if (typeof workspace !== 'string' || !workspace.startsWith('/')) {
    throw new SshRemoteError('INVALID_REQUEST', 'The remote workspace is not usable.');
  }
  const line = detachedCommandLine(
    [interpreter.node, interpreter.dsh, '--profile', profileId, '--host', '127.0.0.1', '--port', '0', '--no-open'],
    workspace,
    { binDirectory: interpreterBinDirectory(interpreter.node) },
  );
  // The login shell carries the user's nvm setup; the bin directory prefix also
  // covers a nvm that is only loaded for interactive shells, so the Host's
  // plugin manager can spawn `pnpm` later.
  const started = await channel.exec({ command: 'sh', args: ['-lc', line], signal });
  if (started.code !== 0) throw new SshRemoteError('REMOTE_HOST_START_FAILED', 'The remote dsh could not be started.');
}

/** Waits for a live card of this profile that was not there before. */
export async function waitForProfileCard(channel, { profileId, previousInstanceIds = [] }, { signal, timeoutMs = 90_000, pollMs = 500 } = {}) {
  checkProfile(profileId);
  const seen = new Set(previousInstanceIds);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { hosts } = await readRemoteHostCards(channel, { signal });
    const candidate = hosts.find((card) => card.profileId === profileId
      && card.supervised !== true && !seen.has(card.instanceId));
    if (candidate) {
      const alive = await filterLivePids(channel, [candidate.pid], { signal });
      if (alive.has(candidate.pid)) return candidate;
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  return null;
}
