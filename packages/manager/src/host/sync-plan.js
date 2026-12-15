// The plugin half of "sync & update": what a foreign profile lacks compared
// with this machine, and how one plugin is installed on it with the remote
// machine's own `dsh`.

import { compareVersions } from './registry.js';
import { interpreterBinDirectory, searchPathPrefix, shellQuote } from './shell.js';
import { SshRemoteError } from './ssh/errors.js';

/** Desktop-only packages never belong on a guest Web profile. */
const DESKTOP_ONLY = new Set(['dsh-workspace-shell', 'dsh-pet', '@xmanrui/dsh-im', '@local/dsh-preset-whale-maid']);

function localSpec(value) {
  return typeof value === 'string' && /^(?:file:|link:|github:|git:|git\+|https?:\/\/)/iu.test(value);
}

/**
 * A spec that only resolves on the machine that typed it: `file:`/`link:`
 * installs and relative/absolute paths. It must never be pushed to a profile
 * on another machine.
 */
const MACHINE_LOCAL_SPEC = /(?:^|[\s"'=])(?:file|link):|^\.{0,2}\//u;

/**
 * Strips the range and release prefixes pnpm writes into manifests, so `^1.2.3`
 * and `1.2.3` describe the same pinned version. Anything else is returned
 * unchanged and is handled as an unparsable spec by the caller.
 */
function normalizeSpecVersion(value) {
  return typeof value === 'string' ? value.trim().replace(/^[~^v]+/u, '') : '';
}

/**
 * What to install on a foreign profile so it matches this machine.
 *
 * Direction is deliberately one-way and conservative: install what the remote
 * lacks, upgrade what is older, never downgrade a newer remote plugin, never
 * push a local path (`file:`/`link:`) that only exists on this machine, and
 * never touch Desktop-only packages. A remote spec that is not a pinned
 * version and not a recognizable source is skipped as `unknown-spec` instead
 * of being mistaken for a newer remote version.
 *
 * @returns {{install: {name: string, spec: string, reason: string}[], skipped: {name: string, reason: string}[]}}
 */
export function planDiscoveredSync({ localBundles = [], remoteDependencies = {} } = {}) {
  const install = [];
  const skipped = [];
  for (const bundle of Array.isArray(localBundles) ? localBundles : []) {
    const name = typeof bundle?.name === 'string' ? bundle.name : null;
    const version = typeof bundle?.version === 'string' ? bundle.version : null;
    if (!name || !version) continue;
    if (bundle.enabled === false || bundle.availability === 'missing') continue;
    if (DESKTOP_ONLY.has(name) || name.startsWith('@local/')) continue;
    // Official bundles ship with the DSH installation on both sides; adding them
    // to the remote profile pins this machine's version over the remote's own.
    if (bundle.official === true || name.startsWith('@deepseek-ai/')) {
      skipped.push({ name, reason: 'official' });
      continue;
    }
    if (MACHINE_LOCAL_SPEC.test(version)) { skipped.push({ name, reason: 'local-source' }); continue; }
    const remote = remoteDependencies[name];
    if (!remote) { install.push({ name, spec: `${name}@${version}`, reason: 'missing' }); continue; }
    if (localSpec(remote)) { skipped.push({ name, reason: 'local-spec' }); continue; }
    const localVersion = normalizeSpecVersion(version);
    const remoteVersion = normalizeSpecVersion(String(remote));
    if (localVersion === remoteVersion) continue;
    let order;
    try { order = compareVersions(localVersion, remoteVersion); } catch { order = null; }
    if (order === null) { skipped.push({ name, reason: 'unknown-spec' }); continue; }
    if (order === 0) continue;
    if (order > 0) install.push({ name, spec: `${name}@${version}`, reason: 'upgrade' });
    else skipped.push({ name, reason: 'remote-newer' });
  }
  return { install, skipped };
}

/** Reads a remote profile's dependency map. */
export async function readRemoteProfileDependencies(channel, profileId, { signal } = {}) {
  if (typeof profileId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(profileId)) {
    throw new SshRemoteError('INVALID_REQUEST', 'The profile identifier is not usable.');
  }
  const script = `cat "$HOME/.dsh/profiles/${profileId}/package.json"`;
  const result = await channel.exec({ command: 'sh', args: ['-c', script], signal });
  if (result.code !== 0) throw new SshRemoteError('REMOTE_PLUGIN_SYNC_FAILED', 'The remote profile manifest could not be read.');
  let manifest;
  try { manifest = JSON.parse(result.stdout); } catch { throw new SshRemoteError('REMOTE_PLUGIN_SYNC_FAILED', 'The remote profile manifest is not valid JSON.'); }
  const dependencies = manifest?.dependencies;
  return dependencies && typeof dependencies === 'object' && !Array.isArray(dependencies) ? dependencies : {};
}

/**
 * Runs `dsh plugin --profile <profile> add <spec>` on the remote with the same
 * interpreter the Host was started with.
 */
export async function installRemotePlugin(channel, { argv, profileId, spec }, { signal, timeoutMs = 600_000 } = {}) {
  if (!Array.isArray(argv) || argv.length < 2) throw new SshRemoteError('INVALID_REQUEST', 'The Host card has no usable interpreter.');
  // `dsh plugin` shells out to pnpm. A login shell usually has the user's nvm
  // setup, and the interpreter's own bin directory covers machines where nvm
  // is only loaded for interactive shells.
  const line = `${searchPathPrefix(interpreterBinDirectory(argv[0]))}exec ${[argv[0], argv[1], 'plugin', '--profile', profileId, 'add', spec].map(shellQuote).join(' ')}`;
  const result = await channel.exec({
    command: 'sh',
    args: ['-lc', line],
    signal,
    timeoutMs,
    maxStdoutBytes: 64 * 1024,
    maxStderrBytes: 64 * 1024,
  });
  return {
    ok: result.code === 0,
    code: result.code,
    detail: String(result.stderr ?? '').trim().split('\n').slice(-3).join(' '),
  };
}

/**
 * A stable fingerprint of a remote dependency map. Used to decide whether a
 * remembered set of refused patch entries is still being judged against the same
 * machine state: a new plugin can make a previously unknown entry resolvable.
 */
export function dependencyHash(dependencies) {
  if (!dependencies || typeof dependencies !== 'object') return null;
  const entries = Object.entries(dependencies)
    .filter(([name, spec]) => typeof name === 'string' && typeof spec === 'string')
    .sort(([left], [right]) => left.localeCompare(right));
  let hash = 0x811c9dc5;
  for (const [name, spec] of entries) {
    for (const char of `${name}\u0000${spec}\u0001`) {
      hash ^= char.codePointAt(0);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
  }
  return `${entries.length}-${hash.toString(16)}`;
}
