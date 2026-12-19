// Remote process control over plain SSH: which reported pids are alive, how a
// Host is terminated, and how its own command line is replayed detached so the
// replacement survives the SSH session that started it.

import { readRemoteHostCards } from './cards.js';
import { getLogger } from '../logging.js';
import { interpreterBinDirectory, searchPathPrefix, shellQuote } from './shell.js';
import { SshRemoteError } from './ssh/errors.js';

const log = getLogger('ssh-remote.process');

/**
 * Which of these remote pids are still alive. One extra round trip, and the only
 * way to tell a running Host from a card its dead process left behind.
 */
export async function filterLivePids(channel, pids, { signal } = {}) {
  const candidates = [...new Set(pids)].filter((pid) => Number.isInteger(pid) && pid > 0 && pid < 2 ** 31);
  if (!candidates.length) return new Set();
  const script = 'for p in ' + candidates.join(' ') + '; do kill -0 "$p" 2>/dev/null && printf "%s\\n" "$p"; done';
  const result = await channel.exec({ command: 'sh', args: ['-c', script], signal, maxStdoutBytes: 4096 });
  if (result.code !== 0) return new Set();
  return new Set(String(result.stdout).split('\n').map((line) => Number(line.trim())).filter((pid) => Number.isInteger(pid) && pid > 0));
}

/** SIGTERM, then SIGKILL when the Host ignores it. Returns whether it is gone. */
export async function terminateRemoteProcess(channel, pid, { signal, graceMs = 8_000, pollMs = 200 } = {}) {
  if (!Number.isInteger(pid) || pid < 2) throw new SshRemoteError('INVALID_REQUEST', 'The Host pid is not usable.');
  const terminated = await channel.exec({ command: 'kill', args: ['-TERM', String(pid)], signal });
  if (terminated.code !== 0) return false;
  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline) {
    const alive = await filterLivePids(channel, [pid], { signal });
    if (!alive.has(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  await channel.exec({ command: 'kill', args: ['-KILL', String(pid)], signal }).catch((cause) => {
    log.warn('failed to send SIGKILL to remote Host process', {
      event: 'process.kill.failed', pid, error: cause,
    });
  });
  const deadlineForKill = Date.now() + 3_000;
  while (Date.now() < deadlineForKill) {
    const alive = await filterLivePids(channel, [pid], { signal });
    if (!alive.has(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  return false;
}

/**
 * The shell line that starts a Host away from the SSH session.
 *
 * `nohup cmd &` alone is not enough: the background process stays in the
 * session's process group, and sshd keeps the exec channel open until the whole
 * session exits — the launch appears to hang for the client's full timeout even
 * though the Host is already running. `setsid` gives it its own session, so the
 * channel closes as soon as the shell returns. macOS has no `setsid`, so the
 * plain `nohup` branch stays as the fallback.
 */
export function detachedCommandLine(argv, cwd, { binDirectory = null } = {}) {
  const command = argv.map(shellQuote).join(' ');
  const redirect = '>/dev/null 2>&1 < /dev/null';
  return `${searchPathPrefix(binDirectory)}cd ${shellQuote(cwd)} && if command -v setsid >/dev/null 2>&1; then setsid ${command} ${redirect} & else nohup ${command} ${redirect} & fi`;
}

/**
 * The replay of a Host command line, pinned to the port its open tabs are
 * forwarded to. DSH binds its login cookie to `127.0.0.1:<port>`: a Host
 * replayed with `--port 0` comes back on a new random port and every open tab
 * and forward dies. A `--port 0` (or a missing `--port`) is replaced with the
 * card's port; an explicit port is replayed unchanged, and a command line
 * without a usable port is replayed verbatim.
 */
export function pinnedArgv(argv, port) {
  const usable = Number.isInteger(port) && port >= 1 && port <= 65_535 ? port : null;
  if (!Array.isArray(argv) || usable === null) return [...(argv ?? [])];
  const index = argv.findIndex((value) => value === '--port');
  if (index >= 0 && argv.length > index + 1) {
    if (argv[index + 1] !== '0') return [...argv];
    const next = [...argv];
    next[index + 1] = String(usable);
    return next;
  }
  return [...argv, '--port', String(usable)];
}

/**
 * Starts the card's own command line again, detached, so it survives this SSH
 * session. `nohup` is the portable detach: macOS has no `setsid`. The card's
 * port is pinned (see `pinnedArgv`) so tabs and forwards keep working.
 */
export async function respawnRemoteProcess(channel, { argv, cwd, port }, { signal } = {}) {
  if (!Array.isArray(argv) || argv.length === 0 || typeof cwd !== 'string' || !cwd.startsWith('/')) {
    throw new SshRemoteError('INVALID_REQUEST', 'The Host card has no usable command line.');
  }
  const replay = pinnedArgv(argv, port);
  const line = detachedCommandLine(replay, cwd, { binDirectory: interpreterBinDirectory(replay[0]) });
  // A login shell adds the user's own environment (nvm, proxy, registry
  // settings); the explicit bin directory still covers profiles that only set
  // up nvm for interactive shells.
  const result = await channel.exec({ command: 'sh', args: ['-lc', line], signal });
  return result.code === 0;
}

/** Waits until a card for the same logical Host reports a new, live process. */
export async function waitForReplacementCard(channel, { hostKey, profileId, previousInstanceId }, { signal, timeoutMs = 25_000, pollMs = 500 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { hosts } = await readRemoteHostCards(channel, { signal });
    const candidate = hosts.find((card) => card.instanceId !== previousInstanceId
      && card.hostKey === hostKey && card.profileId === profileId);
    if (candidate) {
      const alive = await filterLivePids(channel, [candidate.pid], { signal });
      if (alive.has(candidate.pid)) return candidate;
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  return null;
}
