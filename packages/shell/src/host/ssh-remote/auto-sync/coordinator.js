// Desktop -> connected remote Web targets reconciler. Polling the local Desktop
// files is cheap and catches editor writes, plugin-manager changes and external
// edits without depending on a particular editor implementation.

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

import { AutoSyncStore } from './store.js';
import { readDesktopState, readPluginTitles, digest } from './desktop-state.js';
import { collectConfigSchemas } from './config-schema.js';
import { getLogger } from '../../logging.js';
import {
  LOCKED_DESKTOP, LOCKED_TARGET, LEGACY_SSH_MANAGER, PRESET_DESKTOP_ONLY, normalizeWhitelist, pluginGroup,
  buildTargetProjection, defaultWhitelist, collectCredentialOwners,
} from './policy.js';
import { readRemoteTargetState, applyRemoteProjection, restartArgvFromCard } from './remote-ops.js';
import { resolveGuestInterpreter } from '../guest-hosts.js';
import { parsePatchEntries } from '../remote-config.js';
import { readRemoteHostCards } from '../cards.js';
import { filterLivePids } from '../process.js';

const now = () => new Date().toISOString();
const log = getLogger('ssh-remote.auto-sync');
const safeError = (cause) => {
  const code = typeof cause?.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/u.test(cause.code) ? cause.code : 'DESKTOP_SYNC_FAILED';
  return code;
};

export function createServiceTargets(service) {
  return async () => {
    const targets = [];
    for (const record of service.store.list()) {
      const runtime = service.runtime(record.id);
      const channel = runtime.channel;
      if (!channel || channel.closed) continue;
      const session = service.session(record.id);
      if (!session.connected) continue;
      await service.refreshGuestProfiles(session).catch((cause) => {
        log.warn('auto-sync failed to refresh remote profiles', {
          event: 'auto-sync.targets.profiles.failed', hostId: record.id, error: cause,
        });
      });
      const profiles = (Array.isArray(session.profiles) ? session.profiles : []).filter((profile) => profile?.web !== false && typeof profile?.id === 'string');
      for (const profile of profiles) {
        const rawCards = await readRemoteHostCards(channel, { signal: undefined }).then(({ hosts }) => hosts).catch((cause) => {
          log.warn('auto-sync failed to read remote Host cards', {
            event: 'auto-sync.targets.cards.failed', hostId: record.id, profileId: profile.id, error: cause,
          });
          return [];
        });
        const alive = await filterLivePids(channel, rawCards.map((card) => card.pid)).catch((cause) => {
          log.warn('auto-sync failed to verify remote Host processes', {
            event: 'auto-sync.targets.pids.failed', hostId: record.id, profileId: profile.id, error: cause,
          });
          return new Set();
        });
        const card = rawCards.filter((item) => item.profileId === profile.id && alive.has(item.pid))
          .sort((left, right) => Date.parse(right.startedAt) - Date.parse(left.startedAt))[0];
        let interpreter = card ? restartArgvFromCard(card) : null;
        if (!interpreter?.node || !interpreter?.dsh) {
          interpreter = await resolveGuestInterpreter(channel, { profileId: profile.id }).catch((cause) => {
            log.warn('auto-sync failed to resolve remote interpreter', {
              event: 'auto-sync.targets.interpreter.failed', hostId: record.id, profileId: profile.id, error: cause,
            });
            return null;
          });
        }
        if (!interpreter?.node || !interpreter?.dsh) continue;
        targets.push({
          key: `${record.id}:${profile.id}`,
          hostId: record.id,
          hostName: record.name ?? record.hostAlias,
          profileId: profile.id,
          channel,
          interpreter: { node: interpreter.node, dsh: interpreter.dsh },
          async restartHost(signal) {
            const fresh = await readRemoteHostCards(channel, { signal }).then(({ hosts }) => hosts).catch((cause) => {
              log.warn('auto-sync failed to read fresh Host cards before restart', {
                event: 'auto-sync.targets.restart-cards.failed', hostId: record.id, profileId: profile.id, error: cause,
              });
              return [];
            });
            const active = await filterLivePids(channel, fresh.map((item) => item.pid), { signal }).catch((cause) => {
              log.warn('auto-sync failed to verify remote processes before restart', {
                event: 'auto-sync.targets.restart-pids.failed', hostId: record.id, profileId: profile.id, error: cause,
              });
              return new Set();
            });
            const latest = fresh.filter((item) => item.profileId === profile.id && active.has(item.pid))
              .sort((left, right) => Date.parse(right.startedAt) - Date.parse(left.startedAt))[0];
            if (!latest?.instanceId) return;
            await service.restartDiscoveredCard(runtime, latest, { signal });
          },
        });
      }
    }
    return targets;
  };
}

export function createAutoSyncCoordinator(options = {}) {
  const {
    service = null, home, store = null, fsImpl = fs, credentials = null, configEditor = null, settings = null, configSchemas = null,
    intervalMs = 750, debounceMs = 120, timers = { setTimeout, clearTimeout, setInterval, clearInterval },
    listTargets = service ? createServiceTargets(service) : async () => [],
    readDesktop = null, readTarget = readRemoteTargetState,
    applyTarget = (target, opts) => applyRemoteProjection(target.channel, opts),
  } = options;
  if (typeof home !== 'string' || !path.isAbsolute(home)) throw new TypeError('Auto sync needs an absolute DSH home.');
  const storeInstance = store ?? new AutoSyncStore({ file: path.join(home, 'workspace-shell', 'auto-sync', 'state.json'), fsImpl });
  if (typeof storeInstance.load !== 'function') throw new TypeError('Auto sync needs a valid store.');
  let started = false, disposed = false, running = false, pending = false, dirty = true, initialized = false;
  let pollTimer = null, debounceTimer = null;
  let forceKeys = new Set();
  const credentialHashCache = { value: null, restored: false };
  const readConfigSchemas = async () => {
    if (typeof configSchemas === 'function') return await configSchemas();
    if (configSchemas && typeof configSchemas === 'object') return configSchemas;
    return collectConfigSchemas({
      configEditor: typeof configEditor === 'function' ? configEditor() : configEditor,
      settings: typeof settings === 'function' ? settings() : settings,
    });
  };

  const readDesktopStateNow = async () => {
    if (typeof readDesktop === 'function') return readDesktop();
    let owners = {};
    try {
      const editor = typeof configEditor === 'function' ? configEditor() : configEditor;
      if (typeof editor?.entries === 'function') for (const entry of editor.entries()) {
        if (typeof entry?.options?.id === 'string' && typeof entry?.options?.name === 'string') owners[entry.options.id] = entry.options.name;
      }
    } catch (cause) {
      log.debug('auto-sync could not read plugin owner names from config editor', {
        event: 'auto-sync.owners.failed', error: cause,
      });
    }
    return readDesktopState({ home, credentials, fsImpl, extraOwners: owners });
  };
  const credentialFingerprints = (state) => Object.fromEntries(Object.entries(state.credentials ?? {}).sort(([a], [b]) => a.localeCompare(b)).map(([ref, value]) => [ref, digest(`${ref}\u0000${value}`)]));

  async function runTarget(state, target, snapshot, force = false) {
    const key = target.key;
    const existing = snapshot.targets[key] ?? { hostId: target.hostId, profileId: target.profileId };
    const desktopFingerprints = credentialFingerprints(state);
    const targetState = await readTarget(target.channel, { profileId: target.profileId, interpreter: target.interpreter });
    const schemas = await readConfigSchemas();
    // Desktop plugin/version fingerprint: compatibility memory is cleared when
    // the distribution or target environment changes.
    const autoIncompatible = {};
    for (const [name, info] of Object.entries(existing.autoIncompatible ?? {})) {
      // A matching target dependency proves the version installed, so an old
      // failure record is stale and must not keep hiding the plugin.
      if (state.dependencies[name] === info.version && targetState.dependencies?.[name] !== info.version) {
        autoIncompatible[name] = info;
      }
    }
    const desktopCredentialOwners = collectCredentialOwners({
      whitelist: snapshot.whitelist, owners: state.owners, knownPlugins: state.knownPlugins,
      patchText: state.patchText, preferences: state.preferences,
      knownRefs: Object.keys(state.credentials ?? {}),
    });
    const known = [...new Set([...Object.keys(state.dependencies), ...(targetState.knownPlugins ?? []), ...(existing.knownPlugins ?? [])])]
      .filter((name) => name !== LEGACY_SSH_MANAGER).sort();
    const rejections = (existing.rejectedConfig ?? []).filter((item) => {
      const entry = parseEntriesSafe(state.patchText).find((row) => row.id === item.id);
      return entry && digest(entry.block) === item.hash;
    }).map((item) => item.id);
    const rejectedPreferences = (existing.rejectedPreferences ?? []).filter((item) => {
      const file = state.preferences.find((row) => row.target === item.path);
      return file && digest(file.text) === item.hash;
    }).map((item) => item.path);
    const projection = buildTargetProjection({
      desktop: {
        dependencies: state.dependencies, bundles: state.bundles, patchText: state.patchText,
        preferences: state.preferences, credentials: state.credentials, knownPlugins: state.knownPlugins,
      },
      target: targetState,
      whitelist: snapshot.whitelist,
      owners: state.owners ?? {},
      autoIncompatible,
      rejectedConfig: rejections,
      rejectedPreferences,
      managedCredentials: existing.managedCredentials ?? [],
      credentialOwners: desktopCredentialOwners,
      protectedPrefixes: [],
      credentialFingerprints: existing.credentialFingerprints ?? {},
      desktopCredentialFingerprints: desktopFingerprints,
      configSchemas: schemas,
    });
      const needsApply = projection.changed || force || forceKeys.has(key) || existing.fingerprint !== state.publicFingerprint || existing.status === 'syncing';
    const baseTarget = {
      ...existing, hostId: target.hostId, hostName: target.hostName ?? existing.hostName ?? target.hostId,
      profileId: target.profileId, lastSeenAt: now(), knownPlugins: known,
      autoIncompatible,
      autoExcluded: projection.exclusions.slice(0, 512),
      needsLogin: Object.keys(state.credentials ?? {}).length ? [] : [],
    };
    if (!needsApply) {
      // Matching fingerprints mean the current Desktop state is already
      // applied. An old apply-scope error is therefore stale state left by an
      // earlier transient failure; clear it on the next poll after restart
      // instead of keeping the card on "需要处理" forever. Credential errors
      // still need an explicit retry/change and stay visible.
      const attention = (existing.attention ?? []).filter((item) => item.scope !== 'apply');
      await storeInstance.setTarget(key, {
        ...baseTarget, fingerprint: state.publicFingerprint, status: attention.length ? 'attention' : 'synced',
        lastError: attention[0]?.reason ?? null, attention,
        counts: projectionCounts(projection), autoExcluded: projection.exclusions.slice(0, 512),
      });
      log.debug('auto-sync target already aligned', {
        event: 'auto-sync.target.aligned', key, hostId: target.hostId, profileId: target.profileId,
        status: attention.length ? 'attention' : 'synced',
      });
      return { key, changed: false, status: attention.length ? 'attention' : 'synced' };
    }
    log.info('auto-sync applying target', {
      event: 'auto-sync.target.applying', key, hostId: target.hostId, profileId: target.profileId,
      force, changedDesktop: projection.changed,
    });
    await storeInstance.setTarget(key, { ...baseTarget, status: 'syncing', lastError: null });
    let applied;
    try {
      applied = await applyTarget(target, {
        profileId: target.profileId, interpreter: target.interpreter, targetState, plan: projection,
        restartHost: (signal) => target.restartHost(signal),
      });
    } catch (cause) {
      log.error('auto-sync target apply failed', {
        event: 'auto-sync.target.apply.failed', key, hostId: target.hostId, profileId: target.profileId, error: cause,
      });
      await storeInstance.setTarget(key, { ...baseTarget, status: 'error', lastError: safeError(cause), fingerprint: null });
      return { key, changed: false, status: 'error', error: safeError(cause) };
    }
    forceKeys.delete(key);
    if (!applied.ok) {
      const code = safeError(applied.error);
      const nowIso = now();
      // Losing the SSH channel during an apply is an offline condition, not a
      // permanent configuration problem. Keep the target pending and retry from
      // the latest Desktop state after reconnect instead of raising attention.
      const transportFailure = /^(?:SSH_(?:CONNECTION|CHANNEL|EXEC|SFTP|UPLOAD|PROTOCOL)_FAILED|REMOTE_SYNC_EXEC_FAILED)$/u.test(code);
      if (transportFailure) {
        log.warn('auto-sync target apply lost its SSH transport', {
          event: 'auto-sync.target.transport-failed', key, hostId: target.hostId, profileId: target.profileId, code,
        });
        await storeInstance.setTarget(key, {
          ...baseTarget, status: 'pending', lastError: code, fingerprint: null,
          autoIncompatible: existing.autoIncompatible ?? {}, attention: [],
        });
        return { key, changed: false, status: 'pending', error: code };
      }
      const nextIncompatible = { ...(existing.autoIncompatible ?? {}) };
      // An install or post-apply restart failure is attributed to the newly
      // changed plugin versions; next pass retries without them.
      if (projection.plugins.install.length > 0) {
        for (const item of projection.plugins.install) nextIncompatible[item.name] = { version: item.spec, reason: code };
      }
      const hasRetry = Object.keys(nextIncompatible).length > Object.keys(existing.autoIncompatible ?? {}).length;
      log.warn('auto-sync target apply reported an error', {
        event: 'auto-sync.target.apply.error', key, hostId: target.hostId, profileId: target.profileId,
        code, transportFailure, willRetry: hasRetry,
      });
      const attention = [{ scope: 'apply', field: key, reason: code }, ...(existing.attention ?? [])].slice(0, 32);
      await storeInstance.setTarget(key, {
        ...baseTarget, status: hasRetry ? 'pending' : 'error', lastError: code, fingerprint: hasRetry ? existing.fingerprint : null,
        autoIncompatible: nextIncompatible, attention: hasRetry ? [] : attention,
      });
      return { key, changed: false, status: hasRetry ? 'pending' : 'error', error: code };
    }
    const rejectedMap = new Map((existing.rejectedConfig ?? []).map((item) => [item.id, item]));
    for (const id of applied.rejectedConfig ?? []) {
      const entry = parseEntriesSafe(state.patchText).find((row) => row.id === id);
      rejectedMap.set(id, { id, hash: entry ? digest(entry.block) : '', reason: 'rejected-by-host' });
    }
    // Drop rejection memory for entries that vanished or whose Desktop content changed.
    for (const [id, item] of rejectedMap) {
      const entry = parseEntriesSafe(state.patchText).find((row) => row.id === id);
      if (!entry || digest(entry.block) !== item.hash) rejectedMap.delete(id);
    }
    const nextIncompatible = {};
    for (const [name, info] of Object.entries(autoIncompatible)) {
      if (state.dependencies[name] === info.version) nextIncompatible[name] = info;
    }
    for (const item of projection.plugins.install) {
      // Only clear an incompatibility record after that exact version applied.
      if (nextIncompatible[item.name]?.version === item.spec) delete nextIncompatible[item.name];
    }
    const nextManaged = projection.credentials.nextManaged;
    const nextFingerprints = {};
    const previousFingerprints = existing.credentialFingerprints ?? {};
    for (const ref of nextManaged) {
      // A failed credential batch keeps the previous fingerprint so the next
      // change or explicit retry still sees the difference. Success records
      // only the non-reversible fingerprint, never the secret value.
      if (!applied.credentialError && desktopFingerprints[ref]) nextFingerprints[ref] = desktopFingerprints[ref];
      else if (previousFingerprints[ref]) nextFingerprints[ref] = previousFingerprints[ref];
    }
    const credentialOwners = {};
    for (const ref of nextManaged) if (typeof desktopCredentialOwners[ref] === 'string') credentialOwners[ref] = desktopCredentialOwners[ref];
    // A successful apply replaces the target's failure state: old transient
    // apply errors must not leave the card stuck on "需要处理" after a retry
    // already succeeded. Only a credential failure from this run stays open.
    const attention = applied.credentialError
      ? [{ scope: 'credential', field: 'api-keys', reason: applied.credentialError }]
      : [];
    const status = attention.length ? 'attention' : 'synced';
    await storeInstance.setTarget(key, {
      ...baseTarget, status, fingerprint: state.publicFingerprint, lastSyncAt: now(), lastError: attention[0]?.reason ?? null,
      counts: projectionCounts(projection), autoIncompatible: nextIncompatible,
      rejectedConfig: [...rejectedMap.values()], rejectedPreferences: existing.rejectedPreferences ?? [],
      managedCredentials: nextManaged, credentialFingerprints: nextFingerprints, credentialOwners,
      attention, autoExcluded: projection.exclusions.slice(0, 512),
    });
    if (attention.length) {
      log.warn('auto-sync target finished with attention', {
        event: 'auto-sync.target.attention', key, hostId: target.hostId, profileId: target.profileId,
        attention: attention.map((item) => item.reason), credentialError: applied.credentialError ?? null,
      });
    } else {
      log.info('auto-sync target synced', {
        event: 'auto-sync.target.synced', key, hostId: target.hostId, profileId: target.profileId,
        profileChanged: applied.profileChanged === true,
        pluginsInstalled: (projection.plugins.install ?? []).map((item) => item.name),
        pluginsRemoved: (projection.plugins.remove ?? []).map((item) => item.name),
        configChanged: projection.patch.changed === true,
        preferencesChanged: projection.preferences.writes.length + projection.preferences.deletes.length,
        credentialError: applied.credentialError ?? null,
      });
    }
    return { key, changed: applied.profileChanged, status, automatic: projection.plugins.install, removed: projection.plugins.remove };
  }

  function projectionCounts(projection) {
    return {
      plugins: projection.plugins.install.length + projection.plugins.remove.length,
      config: projection.patch.changed ? projection.patch.ids.length : 0,
      preferences: projection.preferences.writes.length + projection.preferences.deletes.length,
    };
  }

  async function tick(force = false) {
    if (disposed) return [];
    if (running) { pending = true; return []; }
    running = true;
    try {
      const snapshot = await storeInstance.load().then(() => storeInstance.snapshot());
      const state = await readDesktopStateNow();
      const credFingerprint = state.credentialFingerprint ?? digest(Object.entries(state.credentials ?? {}));
      const credentialsChanged = credentialHashCache.restored && credentialHashCache.value !== credFingerprint;
      if (force) dirty = true;
      const pendingTarget = Object.values(snapshot.targets).some((target) => target.status === 'pending' || target.status === 'syncing');
      const changedDesktop = Object.values(snapshot.targets).some((target) => target.fingerprint !== null && target.fingerprint !== state.publicFingerprint);
      if (!dirty && !force && initialized && !credentialsChanged && !pendingTarget && !changedDesktop && forceKeys.size === 0) return [];
      dirty = false;
      const targets = await listTargets();
      const active = new Set();
      const results = [];
      for (const target of targets) {
        if (!target?.channel || target.channel.closed) continue;
        active.add(target.key);
        // Fresh snapshot per target so whitelist changes/previous target updates persist.
        const current = storeInstance.snapshot();
        const result = await runTarget(state, target, current, force);
        results.push(result);
      }
      // A saved target that is offline remains pending, never reported synced.
      const knownTargets = Object.values(storeInstance.snapshot().targets);
      if (knownTargets.some((target) => !active.has(`${target.hostId}:${target.profileId}`)
        && (target.status !== 'pending' || target.fingerprint !== null))) {
        await storeInstance.update((draft) => {
          for (const [key, target] of Object.entries(draft.targets)) {
            if (!active.has(key) && (target.status !== 'pending' || target.fingerprint !== null)) { target.status = 'pending'; target.fingerprint = null; }
          }
        }).catch((cause) => {
          log.warn('auto-sync failed to mark offline target pending', {
            event: 'auto-sync.offline-mark.failed', error: cause,
          });
        });
      }
      credentialHashCache.value = credFingerprint;
      credentialHashCache.restored = true;
      initialized = true;
      return results;
    } catch (cause) {
      // Keep the last safe state; the next tick retries instead of throwing out of the timer.
      log.error('auto-sync tick failed', { event: 'auto-sync.tick.failed', force, error: cause });
      return [{ status: 'error', error: safeError(cause) }];
    } finally {
      running = false;
      if (pending && !disposed) { pending = false; queueMicrotask(() => { void tick(); }); }
    }
  }

  const markDirty = () => {
    dirty = true;
    if (disposed) return;
    if (debounceTimer !== null) timers.clearTimeout(debounceTimer);
    debounceTimer = timers.setTimeout(() => { debounceTimer = null; void tick(); }, debounceMs);
    debounceTimer?.unref?.();
  };
  const start = () => {
    if (started || disposed) return;
    started = true;
    log.info('auto-sync started', { event: 'auto-sync.started', intervalMs, debounceMs, home });
    pollTimer = timers.setInterval(() => void tick(), intervalMs);
    pollTimer?.unref?.();
    void tick();
  };
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    if (pollTimer !== null) timers.clearInterval(pollTimer);
    if (debounceTimer !== null) timers.clearTimeout(debounceTimer);
    pollTimer = null; debounceTimer = null;
    log.info('auto-sync stopped', { event: 'auto-sync.stopped' });
  };
  const stateForUi = async () => {
    const snapshot = await storeInstance.load().then(() => storeInstance.snapshot());
    const state = await readDesktopStateNow().catch((cause) => {
      log.warn('auto-sync failed to read Desktop state for UI', {
        event: 'auto-sync.ui-state.failed', error: cause,
      });
      return { dependencies: {}, knownPlugins: [], preferences: [], credentials: {} };
    });
    const names = new Set([...Object.keys(state.dependencies ?? {}), ...snapshot.whitelist]);
    for (const target of Object.values(snapshot.targets)) for (const name of target.knownPlugins ?? []) if (name !== LEGACY_SSH_MANAGER) names.add(name);
    for (const name of [...LOCKED_DESKTOP, ...LOCKED_TARGET]) names.add(name);
    const titles = await readPluginTitles({ home, names: [...names], fsImpl });
    const plugins = [...names].sort().map((name) => {
      const group = pluginGroup(name);
      const locked = group === 'locked-desktop' || group === 'locked-target';
      return {
        name, group, locked,
        title: titles[name]?.zh ?? name,
        titleEn: titles[name]?.en ?? titles[name]?.zh ?? name,
        checked: locked ? true : snapshot.whitelist.includes(name),
        preset: PRESET_DESKTOP_ONLY.includes(name),
        platformOnly: group === 'locked-desktop' ? 'desktop' : group === 'locked-target' ? 'web' : null,
        autoIncompatible: Object.values(snapshot.targets).some((target) => target.autoIncompatible?.[name]),
      };
    });
    const targets = Object.values(snapshot.targets).map((target) => ({
      key: `${target.hostId}:${target.profileId}`, hostId: target.hostId, hostName: target.hostName ?? target.hostId,
      profileId: target.profileId, status: target.status, lastSyncAt: target.lastSyncAt, lastError: target.lastError,
      counts: target.counts, needsLogin: target.needsLogin ?? [],
      attention: target.attention ?? [], autoExcluded: target.autoExcluded ?? [],
      autoIncompatible: Object.entries(target.autoIncompatible ?? {}).map(([name, info]) => ({ name, version: info.version, reason: info.reason })),
    }));
    return {
      ok: true, whitelist: snapshot.whitelist, locked: [...LOCKED_DESKTOP, ...LOCKED_TARGET], presets: [...PRESET_DESKTOP_ONLY],
      plugins, targets,
    };
  };
  const setWhitelisted = async (name, enabled) => {
    const group = pluginGroup(name);
    if (group === 'locked-desktop' || group === 'locked-target') throw Object.assign(new Error('Infrastructure components cannot be changed.'), { code: 'INVALID_REQUEST' });
    if (typeof enabled !== 'boolean') throw Object.assign(new Error('enabled must be boolean.'), { code: 'INVALID_REQUEST' });
    await storeInstance.setWhitelisted(name, enabled);
    forceKeys = new Set(Object.keys(storeInstance.snapshot().targets).map(String));
    markDirty();
  };
  const retry = async (hostId = null) => {
    const snapshot = storeInstance.snapshot();
    for (const [key, target] of Object.entries(snapshot.targets)) {
      if (hostId && target.hostId !== hostId) continue;
      forceKeys.add(key);
    }
    await storeInstance.update((draft) => {
      for (const target of Object.values(draft.targets)) {
        if (hostId && target.hostId !== hostId) continue;
        target.autoIncompatible = {};
        target.attention = [];
        target.rejectedConfig = [];
        target.status = 'pending';
        target.fingerprint = null;
      }
    });
    markDirty();
  };
  return { store: storeInstance, start, dispose, tick, markDirty, stateForUi, setWhitelisted, retry, readDesktopStateNow, isRunning: () => running };
}

function parseEntriesSafe(text) {
  try { return parsePatchEntries(text); } catch (cause) {
    log.debug('auto-sync patch text could not be parsed', { event: 'auto-sync.patch-parse.failed', error: cause });
    return [];
  }
}
