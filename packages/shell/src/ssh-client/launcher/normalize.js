// Pure data normalization for the SSH panel: service payloads are reduced
// to fixed shapes here, and the phase/state vocabularies live with the
// reducers that use them. No React, no I/O.

import { ERROR_KEYS, NOTICE_KEYS } from './messages.js';

export const CONNECTED_PHASES = new Set(['connected', 'ready', 'switching']);
export const PHASES = new Set(['idle', 'connecting', 'resolving', 'verifying_host', 'authenticating', 'inspecting', 'installing', 'upgrading',
  'attaching', 'starting', 'forwarding', 'syncing_plugins', 'syncing_config', 'ready', 'switching', 'connected',
  'reconnecting', 'syncing', 'cancelling', 'failed', 'offline', 'unknown']);
export const HOST_STATES = new Set(['idle', 'starting', 'running', 'stopping', 'offline', 'failed', 'unknown']);
export const PORT_STATES = new Set(['opening', 'active', 'closing', 'closed', 'failed', 'unknown']);
export const OPEN_PROGRESS_PHASES = new Set(['checking', 'installing', 'installing_guest', 'restarting', 'starting', 'opening']);

export function object(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}
export function firstString(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return '';
}
export function token(value, allowed, fallback) {
  const text = firstString(value).toLowerCase().replace(/-/gu, '_');
  return allowed.has(text) ? text : fallback;
}
export function safePort(value, min, max) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= min && number <= max ? number : null;
}
export function safeError(cause) {
  const raw = object(cause);
  const code = firstString(raw.code);
  return { code: /^[A-Z][A-Z0-9_]{0,63}$/u.test(code) ? code : 'SSH_REMOTE_REQUEST_FAILED' };
}
export function payload(value) {
  const raw = object(value);
  if (raw.ok === true && raw.result && typeof raw.result === 'object' && !Array.isArray(raw.result)
    && !Array.isArray(raw.connections) && !Array.isArray(raw.profiles) && !Array.isArray(raw.hosts)
    && raw.instanceId === undefined && raw.profileId === undefined) return raw.result;
  return raw;
}
export function normalizePortForward(value) {
  const raw = object(value);
  const id = firstString(raw.id);
  if (!id) return null;
  return {
    id,
    name: firstString(raw.name),
    state: token(raw.state ?? raw.status, PORT_STATES, 'unknown'),
    localHost: firstString(raw.localHost, raw.bindHost, '127.0.0.1'),
    localPort: safePort(raw.localPort, 0, 65_535),
    remoteHost: firstString(raw.remoteHost, raw.targetHost, '127.0.0.1'),
    remotePort: safePort(raw.remotePort, 1, 65_535),
    error: raw.error ? safeError(raw.error) : null,
  };
}
export function normalizePorts(value) {
  const list = Array.isArray(value) ? value : [];
  return list.map(normalizePortForward).filter(Boolean).slice(0, 128);
}
export function normalizeConnection(value) {
  const raw = object(value);
  const id = firstString(raw.id, raw.hostId, raw.connectionId);
  if (!id) return null;
  const identityFiles = Array.isArray(raw.identityFiles) ? raw.identityFiles : raw.identityFile ? [raw.identityFile] : [];
  return {
    id,
    name: firstString(raw.name, raw.displayName, raw.hostAlias, id),
    hostAlias: firstString(raw.hostAlias, raw.alias, raw.sshHost),
    autoConnect: raw.autoConnect === true,
    // The status payload reports this alongside the phase; the auto-connect
    // poll relies on it to stop once every connection has settled.
    connected: raw.connected === true,
    phase: token(raw.phase ?? raw.status ?? raw.state, PHASES, 'unknown'),
    remoteVersion: firstString(raw.remoteVersion, raw.remoteDshVersion, raw.lastServerVersion),
    instanceId: firstString(raw.instanceId, raw.lastInstanceId),
    hostName: firstString(raw.hostName, raw.hostname),
    user: firstString(raw.user),
    port: safePort(raw.port, 1, 65_535),
    identityFiles: identityFiles.filter((item) => typeof item === 'string' && item.trim()).slice(0, 8),
    hostCount: Number.isSafeInteger(raw.hostCount) && raw.hostCount >= 0 ? raw.hostCount : Number.isSafeInteger(raw.hosts) ? raw.hosts : null,
    pluginAlignment: normalizePluginAlignment(raw.pluginAlignment),
    portForwards: normalizePorts(Array.isArray(raw.portForwards) ? raw.portForwards : raw.ports),
    error: raw.error ? safeError(raw.error) : null,
  };
}
export function normalizePluginAlignment(value) {
  const raw = object(value);
  if (!Object.hasOwn(raw, 'ok') && !Array.isArray(raw.items)) return null;
  const items = (Array.isArray(raw.items) ? raw.items : []).slice(0, 32).map((item) => {
    const entry = object(item);
    const name = firstString(entry.name);
    if (!name) return null;
    const error = firstString(entry.error?.code);
    return {
      name: name.slice(0, 256),
      fromVersion: firstString(entry.fromVersion).slice(0, 128),
      toVersion: firstString(entry.toVersion).slice(0, 128),
      ok: entry.ok === true,
      application: firstString(entry.application).slice(0, 64),
      ...error ? { error: { code: error } } : {},
    };
  }).filter(Boolean);
  return { ok: raw.ok === true, items, restarted: raw.restarted === true };
}
export const UPGRADE_PHASES = new Set(['running', 'done', 'failed']);
export const UPGRADE_STEPS = new Set(['runtime', 'plugins']);
export function normalizeUpgrade(value) {
  const raw = object(value);
  if (!UPGRADE_PHASES.has(raw.phase)) return null;
  const step = UPGRADE_STEPS.has(raw.step) ? raw.step : null;
  const error = firstString(raw.error?.code);
  const items = (Array.isArray(raw.items) ? raw.items : []).slice(0, 32).map((item) => {
    const entry = object(item);
    const name = firstString(entry.name);
    if (!name) return null;
    const code = firstString(entry.error?.code);
    return {
      name: name.slice(0, 256),
      fromVersion: firstString(entry.fromVersion).slice(0, 128),
      toVersion: firstString(entry.toVersion).slice(0, 128),
      ok: entry.ok === true,
      ...code ? { error: { code } } : {},
    };
  }).filter(Boolean);
  return {
    phase: raw.phase,
    step,
    ...error && /^[A-Z][A-Z0-9_]{0,63}$/u.test(error) ? { error: { code: error } } : {},
    ...items.length ? { items } : {},
  };
}
export function parseSemver(value) {
  const text = firstString(value).replace(/^v/u, '');
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/u.exec(text);
  if (!match) return null;
  return {
    numbers: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] ? match[4].split('.') : [],
  };
}
export function compareSemver(left, right) {
  const a = parseSemver(left);
  const b = parseSemver(right);
  if (!a || !b) return 0;
  for (let index = 0; index < 3; index += 1) {
    if (a.numbers[index] !== b.numbers[index]) return a.numbers[index] > b.numbers[index] ? 1 : -1;
  }
  if (!a.prerelease.length && !b.prerelease.length) return 0;
  if (!a.prerelease.length) return 1;
  if (!b.prerelease.length) return -1;
  const length = Math.max(a.prerelease.length, b.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const leftId = a.prerelease[index];
    const rightId = b.prerelease[index];
    if (leftId === undefined) return -1;
    if (rightId === undefined) return 1;
    const leftNumeric = /^\d+$/u.test(leftId);
    const rightNumeric = /^\d+$/u.test(rightId);
    if (leftNumeric && rightNumeric) {
      if (Number(leftId) !== Number(rightId)) return Number(leftId) > Number(rightId) ? 1 : -1;
    } else if (leftNumeric) return -1;
    else if (rightNumeric) return 1;
    else if (leftId !== rightId) return leftId > rightId ? 1 : -1;
  }
  return 0;
}
export function isNewerVersion(candidate, current) {
  if (!parseSemver(candidate) || !parseSemver(current)) return false;
  return compareSemver(candidate, current) > 0;
}
export function normalizeStatus(value) {
  const raw = payload(value);
  const list = Array.isArray(raw.connections) ? raw.connections : Array.isArray(raw.hosts) ? raw.hosts : [];
  return {
    connections: list.map(normalizeConnection).filter(Boolean).slice(0, 128),
    dshVersion: firstString(raw.dshVersion, raw.localVersion),
  };
}
export function normalizeWebList(value) {
  const raw = payload(value);
  const profiles = [];
  const seen = new Set();
  for (const item of (Array.isArray(raw.profiles) ? raw.profiles : []).slice(0, 256)) {
    const profile = object(item);
    const id = firstString(profile.id, profile.profileId);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    profiles.push({ id, name: firstString(profile.name, profile.profileName), web: profile.web !== false });
  }
  const hosts = (Array.isArray(raw.hosts) ? raw.hosts : []).slice(0, 256).map((item) => {
    const host = object(item);
    const profileId = firstString(host.profileId);
    if (!profileId) return null;
    return {
      profileId,
      profileName: firstString(host.profileName, host.name),
      instanceId: firstString(host.instanceId),
      state: token(host.state ?? host.phase, HOST_STATES, 'unknown'),
      connected: object(host.health).connected === true,
      views: Number.isSafeInteger(host.views) && host.views >= 0 ? Math.min(host.views, 999) : 0,
      dshVersion: firstString(host.dshVersion, host.version),
      latestDshVersion: firstString(host.latestDshVersion),
      pluginsUpgradable: host.pluginsUpgradable === true,
      syncPending: host.syncPending === true ? true : host.syncPending === false ? false : null,
      buildApprovals: (Array.isArray(host.buildApprovals) ? host.buildApprovals : []).slice(0, 16).map((entry) => {
        const name = firstString(entry?.name);
        if (!name) return null;
        const builds = (Array.isArray(entry.builds) ? entry.builds : []).filter((value) => typeof value === 'string').slice(0, 8);
        return { name: name.slice(0, 256), builds };
      }).filter(Boolean),
      upgrade: normalizeUpgrade(host.upgrade),
      error: host.error ? safeError(host.error) : null,
    };
  }).filter(Boolean);
  return {
    profiles: profiles.sort((left, right) => left.id.localeCompare(right.id)),
    hosts,
    profilesSource: raw.profilesSource === 'remote' ? 'remote' : 'default',
    connected: raw.connected === true,
  };
}
export function normalizeSshHost(value) {
  const raw = typeof value === 'string' ? { alias: value } : object(value);
  const alias = firstString(raw.alias, raw.hostAlias, raw.name);
  if (!alias) return null;
  return {
    alias,
    hostName: firstString(raw.hostName, raw.hostname),
    user: firstString(raw.user),
    port: safePort(raw.port, 1, 65_535),
    source: firstString(raw.source),
  };
}
export function normalizeSshHosts(value) {
  const raw = object(value);
  const list = Array.isArray(raw.hosts) ? raw.hosts : Array.isArray(value) ? value : [];
  const seen = new Set();
  return list.map(normalizeSshHost).filter((host) => {
    if (!host || seen.has(host.alias)) return false;
    seen.add(host.alias);
    return true;
  }).slice(0, 256);
}
export function filterSshHosts(hosts, query) {
  const terms = firstString(query).toLocaleLowerCase().split(/\s+/u).filter(Boolean);
  if (!terms.length) return hosts;
  return hosts.filter((host) => {
    const text = `${host.alias} ${host.hostName} ${host.user} ${host.source}`.toLocaleLowerCase();
    return terms.every((term) => text.includes(term));
  });
}
export function loopbackUrl(value) {
  try {
    const url = new globalThis.URL(String(value));
    if (url.protocol !== 'http:' || url.username || url.password || !url.port) return null;
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) return null;
    return url.href;
  } catch {
    return null;
  }
}
export function validatePortDraft(draft) {
  const errors = {};
  const remoteHost = firstString(draft.remoteHost, '127.0.0.1');
  if (remoteHost !== '127.0.0.1') errors.remoteHost = 'portRemoteHost';
  const remoteText = firstString(draft.remotePort);
  if (!/^\d+$/u.test(remoteText) || Number(remoteText) < 1 || Number(remoteText) > 65_535) errors.remotePort = 'portRemoteRequired';
  const localText = firstString(draft.localPort);
  if (localText && (!/^\d+$/u.test(localText) || Number(localText) > 65_535)) errors.localPort = 'portLocalRange';
  return {
    valid: Object.keys(errors).length === 0,
    errors,
    forward: {
      remoteHost,
      remotePort: Number(remoteText),
      ...localText ? { localPort: Number(localText) } : {},
    },
  };
}
export function statusTextFor(t, notice) {
  const code = typeof notice === 'string' ? notice : notice?.code;
  const detail = typeof notice === 'object' && typeof notice?.detail === 'string' ? notice.detail : '';
  if (!code) return detail ? `${t('requestFailed')} (${detail})` : t('requestFailed');
  const key = NOTICE_KEYS[code] ?? ERROR_KEYS[code];
  // An unmapped code still has to be readable: the raw code, and the message
  // the caller carried, are the only way to tell which failure happened.
  if (!key) return detail ? `${t('requestFailed')} (${code}: ${detail})` : `${t('requestFailed')} (${code})`;
  const count = typeof notice === 'object' && Number.isSafeInteger(notice?.count) ? notice.count : undefined;
  return t(key, count);
}
export function phaseText(t, phase) {
  return t('phase_' + (PHASES.has(phase) ? phase : 'unknown'));
}
export function hostStateText(t, state) {
  return t('hostState_' + (HOST_STATES.has(state) ? state : 'unknown'));
}
export function portStateText(t, state) {
  const key = { opening: 'hostState_starting', active: 'hostState_running', closing: 'hostState_stopping', closed: 'hostState_idle', failed: 'hostState_failed' }[state];
  return t(key ?? 'hostState_unknown');
}
export function emptyDetail(hostId = '') {
  return { hostId, phase: 'idle', refreshing: false, profiles: [], hosts: [], discovered: [], profilesSource: 'default', connected: false, error: null };
}
export function normalizeDiscovered(raw) {
  const list = Array.isArray(raw?.hosts) ? raw.hosts : [];
  return list.slice(0, 64).map((item) => {
    const instanceId = firstString(item?.instanceId);
    if (!instanceId || !/^[a-f0-9]{32}$/u.test(instanceId)) return null;
    return {
      instanceId,
      profileId: firstString(item?.profileId),
      pid: Number.isSafeInteger(item?.pid) ? item.pid : null,
      port: Number.isSafeInteger(item?.port) ? item.port : null,
      supervised: item?.supervised === true,
      startedAt: firstString(item?.startedAt),
    };
  }).filter(Boolean);
}

/** Sanitizes the progress a long `/web/open` job reports while it runs. */
export function normalizeOpenProgress(value) {
  const raw = object(value);
  const phase = token(raw.phase, OPEN_PROGRESS_PHASES, null);
  if (!phase) return null;
  const version = (...values) => {
    for (const item of values) {
      if (typeof item !== 'string') continue;
      const text = item.trim();
      if (/^[0-9A-Za-z.+-]{1,64}$/u.test(text)) return text;
    }
    return '';
  };
  return {
    phase,
    fromVersion: version(raw.fromVersion, raw.previousVersion),
    toVersion: version(raw.toVersion, raw.targetVersion, raw.version),
    version: version(raw.version, raw.toVersion, raw.targetVersion),
    guestVersion: version(raw.guestVersion, raw.targetGuestVersion),
    targetGuestVersion: version(raw.targetGuestVersion, raw.guestVersion),
  };
}

export function profileRows(detail) {
  const profiles = new Map();
  for (const profile of detail.profiles) profiles.set(profile.id, { ...profile });
  for (const host of detail.hosts) {
    if (!profiles.has(host.profileId)) profiles.set(host.profileId, { id: host.profileId, name: host.profileName, web: true });
  }
  return [...profiles.values()].sort((left, right) => left.id.localeCompare(right.id)).map((profile) => {
    const candidates = detail.hosts.filter((host) => host.profileId === profile.id);
    const host = candidates.find((item) => item.state === 'running') ?? candidates.find((item) => item.state === 'starting')
      ?? candidates.find((item) => item.state === 'stopping') ?? candidates[0] ?? null;
    return { profile, host };
  });
}
export function publicHost(connection) {
  const raw = object(connection);
  return { id: firstString(raw.id), name: firstString(raw.name, raw.hostAlias, raw.id), hostAlias: firstString(raw.hostAlias) };
}
