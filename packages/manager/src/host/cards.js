// Remote Host cards: a Guest Web Host publishes `<DSH_HOME>/workspace-hosts/
// <instanceId>.json` on its own machine (see `packages/guest/src/host/
// host-card.js`). The local Shell can only read its own disk, so the SSH
// manager reads the cards of a connected host and turns them into rows the
// launcher can open.
//
// The card carries the Host's authenticated page URL; it stays on the server
// side until `attach` builds a forwarded URL for one specific Host. A card is
// untrusted input: a bad one must only disappear from the list, never break it.

import { SshRemoteError } from './ssh/errors.js';

const INSTANCE = /^[a-f0-9]{32}$/u;
const CARD_FILE = /^([a-f0-9]{32})\.json$/u;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const MAX_CARDS = 64;
const MAX_CARD_BYTES = 64 * 1024;
const MAX_OUTPUT_BYTES = 256 * 1024;
// `exit 0` matters: an empty card directory makes the loop's last test fail,
// and a restart passes through exactly that window (old card gone, new one not
// written yet).
const REMOTE_COMMAND = 'for f in "$HOME"/.dsh/workspace-hosts/*.json; do [ -f "$f" ] && cat "$f" && printf "\\n"; done; exit 0';

function timestamp(value) {
  if (typeof value !== 'string') return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function loopbackUrl(value) {
  let url;
  try { url = new URL(value); } catch { return null; }
  const port = Number(url.port);
  if (url.protocol !== 'http:' || !LOOPBACK_HOSTS.has(url.hostname) || !url.port
    || !Number.isInteger(port) || port < 1 || port > 65_535 || url.username || url.password) return null;
  return url;
}

/**
 * Validates one card body. Never throws: a card written by another process is
 * untrusted input, and a bad one must only disappear from the list.
 * @returns {{card: object}|{code: string}}
 */
export function readHostCard(text, instanceId) {
  let value;
  try { value = JSON.parse(text); } catch { return { code: 'HOST_CARD_INVALID' }; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { code: 'HOST_CARD_INVALID' };
  if (value.version !== 1) return { code: 'HOST_CARD_INVALID' };
  if (typeof value.instanceId !== 'string' || !INSTANCE.test(value.instanceId) || value.instanceId !== instanceId) {
    return { code: 'HOST_CARD_INVALID' };
  }
  if (typeof value.hostKey !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(value.hostKey)) {
    return { code: 'HOST_CARD_INVALID' };
  }
  if (typeof value.profile !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(value.profile)) {
    return { code: 'HOST_CARD_INVALID' };
  }
  if (!Number.isInteger(value.pid) || value.pid < 1) return { code: 'HOST_CARD_INVALID' };
  if (!Number.isInteger(value.port) || value.port < 1 || value.port > 65_535) return { code: 'HOST_CARD_INVALID' };
  if (typeof value.supervised !== 'boolean') return { code: 'HOST_CARD_INVALID' };
  if (typeof value.cwd !== 'string' || !value.cwd.startsWith('/') || value.cwd.includes('\0')) return { code: 'HOST_CARD_INVALID' };
  if (!Array.isArray(value.argv) || value.argv.length === 0 || value.argv.length > 256
    || value.argv.some((part) => typeof part !== 'string' || part.includes('\0'))) return { code: 'HOST_CARD_INVALID' };
  const startedAt = timestamp(value.startedAt);
  if (startedAt === null) return { code: 'HOST_CARD_INVALID' };
  const url = loopbackUrl(value.url);
  if (!url) return { code: 'HOST_CARD_URL_REJECTED' };
  if (String(value.url).length > 2_048) return { code: 'HOST_CARD_URL_REJECTED' };
  return {
    card: {
      instanceId,
      hostKey: value.hostKey,
      profileId: value.profile,
      pid: value.pid,
      port: value.port,
      url: url.href,
      supervised: value.supervised,
      startedAt: new Date(startedAt).toISOString(),
      startedAtMs: startedAt,
      cwd: value.cwd,
      argv: [...value.argv],
      guestVersion: typeof value.guestVersion === 'string' ? value.guestVersion : null,
      dshVersion: typeof value.dshVersion === 'string' ? value.dshVersion : null,
    },
  };
}

/**
 * Parses the concatenated card bodies that `REMOTE_COMMAND` prints.
 * @returns {{hosts: object[], skipped: { instanceId: string|null, code: string }[]}}
 */
export function parseHostCards(output) {
  const hosts = [];
  const skipped = [];
  const seen = new Set();
  if (typeof output !== 'string') return { hosts, skipped };
  for (const raw of output.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (line.length > MAX_CARD_BYTES) { skipped.push({ instanceId: null, code: 'HOST_CARD_INVALID' }); continue; }
    let instanceId = null;
    try { instanceId = JSON.parse(line)?.instanceId ?? null; } catch { instanceId = null; }
    if (typeof instanceId !== 'string' || !INSTANCE.test(instanceId)) {
      skipped.push({ instanceId: null, code: 'HOST_CARD_INVALID' });
      continue;
    }
    if (seen.has(instanceId)) continue;
    seen.add(instanceId);
    const result = readHostCard(line, instanceId);
    if (result.code) { skipped.push({ instanceId, code: result.code }); continue; }
    hosts.push(result.card);
  }
  hosts.sort((left, right) => right.startedAtMs - left.startedAtMs);
  return { hosts: hosts.slice(0, MAX_CARDS), skipped };
}

/** What the client may see before it asks to open one Host. No URL, no token. */
export function publicHost(card) {
  return {
    instanceId: card.instanceId,
    profileId: card.profileId,
    pid: card.pid,
    port: card.port,
    supervised: card.supervised,
    startedAt: card.startedAt,
    guestVersion: card.guestVersion,
  };
}

/** Reads the cards of a connected Host. A missing directory is an empty list. */
export async function readRemoteHostCards(channel, { signal } = {}) {
  const result = await channel.exec({
    command: 'sh',
    args: ['-c', REMOTE_COMMAND],
    maxStdoutBytes: MAX_OUTPUT_BYTES,
    signal,
  });
  if (result.code !== 0) {
    throw new SshRemoteError('REMOTE_HOST_DISCOVERY_FAILED', 'The remote Host cards could not be read.');
  }
  return parseHostCards(result.stdout);
}

/**
 * Rewrites a card's authenticated URL onto the local end of a port forward.
 * The path and token are preserved; only host:port changes.
 */
export function forwardedUrl(cardUrl, localPort) {
  if (!Number.isInteger(localPort) || localPort < 1 || localPort > 65_535) {
    throw new SshRemoteError('TUNNEL_FAILED', 'The local port forward did not provide a port.');
  }
  const url = new URL(cardUrl);
  url.hostname = '127.0.0.1';
  url.port = String(localPort);
  return url.href;
}

export { CARD_FILE };
