// Starting and adopting a Guest Web Host over plain SSH: no bundled runtime,
// no controller. The remote machine's own `node` + `dsh` run the Host and its
// card is how we find it again.

import { SshRemoteError } from './ssh/errors.js';
import { detachedCommandLine, filterLivePids, readRemoteHostCards } from './remote-hosts.js';
import { interpreterBinDirectory, searchPathPrefix, shellQuote } from './shell.js';

const PROFILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const VERSION = /^[vV]?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/u;
const NPM_PACKAGE = '@deepseek-ai/dsh';
const INSTALL_TIMEOUT_MS = 600_000;
const HOST_STATUS_SCRIPT = [
  "let raw = '';",
  "process.stdin.setEncoding('utf8');",
  "process.stdin.on('data', (chunk) => { raw += chunk; });",
  "process.stdin.on('end', async () => {",
  '  try {',
  '    const { url: target } = JSON.parse(raw);',
  '    const url = new URL(target);',
  "    if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) process.exit(1);",
  "    const landing = await fetch(url, { redirect: 'manual' });",
  "    const entries = typeof landing.headers.getSetCookie === 'function' ? landing.headers.getSetCookie() : [landing.headers.get('set-cookie')].filter(Boolean);",
  "    const cookie = entries.map((entry) => String(entry).split(';')[0]).filter(Boolean).join('; ');",
  "    const response = await fetch(url.origin + '/api/workspace-host/status', {",
  "      headers: { accept: 'application/json', origin: url.origin, ...(cookie ? { cookie } : {}) },",
  '    });',
  '    if (!response.ok) process.exit(1);',
  '    const status = await response.json();',
  '    process.stdout.write(JSON.stringify(status));',
  '  } catch { process.exit(1); }',
  '});',
].join('\n');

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
  } catch {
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
    throw new SshRemoteError('REMOTE_DSH_ALIGN_FAILED', 'The remote DSH installation could not be aligned.');
  }
  if (result?.code !== 0) {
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
export async function ensureGuestDshVersion(channel, { interpreter, localVersion }, { signal, timeoutMs } = {}) {
  const target = normalizeDshVersion(localVersion);
  if (!target || !interpreter?.node || !interpreter?.dsh) {
    return { interpreter, version: interpreter?.version ?? null, target, aligned: false };
  }
  const current = interpreter.version ?? await probeGuestDshVersion(channel, interpreter, { signal });
  if (current === target) return { interpreter: { ...interpreter, version: target }, version: target, target, aligned: false };
  await installGuestDsh(channel, { interpreter, version: target }, { signal, timeoutMs });
  const verified = await probeGuestDshVersion(channel, interpreter, { signal });
  if (verified !== target) {
    throw new SshRemoteError('REMOTE_DSH_ALIGN_FAILED', 'The remote DSH version did not match after installation.');
  }
  return { interpreter: { ...interpreter, version: target }, version: target, target, aligned: true, previousVersion: current };
}

/**
 * Reads the running Host's own restart status through its authenticated
 * loopback URL. Returns null when the Host cannot be asked; callers only block
 * on a status that positively reports active work.
 */
export async function readGuestHostStatus(channel, { interpreter, card }, { signal, timeoutMs = 20_000 } = {}) {
  if (!interpreter?.node || typeof card?.url !== 'string') return null;
  let result;
  try {
    result = await channel.exec({
      command: interpreter.node,
      args: ['-e', HOST_STATUS_SCRIPT],
      input: JSON.stringify({ url: card.url }),
      signal,
      timeoutMs,
      maxStdoutBytes: 64 * 1024,
      maxStderrBytes: 16 * 1024,
    });
  } catch {
    return null;
  }
  if (result?.code !== 0) return null;
  try {
    const value = JSON.parse(String(result.stdout ?? ''));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/** A Host may be restarted for alignment only when it reports no active work. */
export function guestHostBusy(status) {
  return Boolean(status) && ((Number(status?.busy?.tasks) || 0) > 0 || (Number(status?.busy?.jobs) || 0) > 0);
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
