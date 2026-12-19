import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { homedir } from 'node:os';
import path from 'node:path';

import { getLogger } from '../logging.js';
import { collectConfigSchemas } from './auto-sync/config-schema.js';
import { digest, readDesktopState } from './auto-sync/desktop-state.js';
import { buildTargetProjection, collectCredentialOwners, defaultWhitelist } from './auto-sync/policy.js';
import { applyRemoteProjection, readRemoteTargetState, restartArgvFromCard } from './auto-sync/remote-ops.js';
import { publicError, safeMessage } from './diagnostics.js';
import { parsePatchEntries, readRemoteProfilePatch } from './remote-config.js';
import { addPortForward, createRemoteDiagnosticReport, listPortForwards, removePortForward } from './service-extensions.js';
import {
  ensureGuestDshVersion, ensureRemoteGuestVersion, interpreterFromCard, normalizeDshVersion, probeGuestDshVersion,
  readRemoteGuestVersion, resolveGuestInterpreter, startGuestHost, waitForProfileCard,
} from './guest-hosts.js';
import {
  filterLivePids, forwardedUrl,
  publicHost, readRemoteHostCards, readRemoteProfileDependencies, respawnRemoteProcess,
  terminateRemoteProcess, waitForReplacementCard,
} from './remote-hosts.js';
import { authenticationCallbacks, InteractionBroker, interactiveHostKeyVerifier } from './interactions.js';
import { OperationGuard } from './operations.js';
import { DEFAULT_PROFILE_ID, defaultProfiles, instanceRuntimeMatches, matchesProfile, normalizeInstanceList, normalizeProfileId, normalizeProfiles } from './profiles.js';
import { createLatestVersionCache, isNewerVersion } from './registry.js';
import { SharedStart } from './shared-start.js';
import { SshRemoteError, operationCancelled, operationTimeout } from './ssh/errors.js';

const ACTIVE_PHASES = new Set(['connecting', 'installing', 'upgrading', 'syncing', 'ready', 'switching', 'connected', 'reconnecting']);
const PHASE_PRIORITY = ['failed', 'reconnecting', 'upgrading', 'installing', 'syncing', 'switching', 'starting', 'connecting', 'ready', 'connected', 'idle'];
const DEFAULT_CONNECT_TIMEOUT_MS = 300_000;
const DEFAULT_SYNC_TIMEOUT_MS = 180_000;
const DEFAULT_STOP_TIMEOUT_MS = 150_000;
const MAX_PROFILE_HOSTS = 16;
const MAX_UPGRADE_PLUGINS = 64;
const MAX_UPGRADE_ITEMS = 32;
const UPGRADE_PHASES = new Set(['running', 'done', 'failed']);
const UPGRADE_STEPS = new Set(['runtime', 'plugins']);
const REGISTRY_PROTOCOL_SPEC = /^[A-Za-z][A-Za-z0-9+.-]*:/u;
const LOCAL_SPEC_PATH = /(?:^|[\s("'=])\/(?:[^\s/]+[\\/])+[^\s]*|^[A-Za-z]:[\\/]|^~[\\/]/u;
const TARBALL_SPEC = /\.(?:tgz|tar\.gz|tar|zip)(?:$|[?#])/iu;
const UNSAFE_SPEC_URL = /[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s/]+@|[?&](?:access_?token|api_?key|auth|credential|password|secret|token)=/iu;

function error(code, message, details) {
  return new SshRemoteError(code, message, { details });
}

const FAILED_APPLICATIONS = new Set(['failed', 'cancelled']);

const SOURCE_INSTALL = /^(?:github:|git:|git\+|file:|link:|https?:\/\/)/iu;
const CONFIG_SECRET_KEY = /(?:key|token|secret|password|passphrase|credential|authorization|cookie)/iu;
const CONFIG_LOCAL_PATH = /^(?:\/|~[\\/]|[A-Za-z]:[\\/]|file:|link:)/iu;
const MAX_CONFIG_ENTRIES = 32;
const MAX_CONFIG_DEPTH = 6;
const MAX_CONFIG_KEYS = 64;
const MAX_CONFIG_ARRAY = 64;
const MAX_CONFIG_STRING = 2048;

/** The package a config entry belongs to: `@scope/pkg/sub` -> `@scope/pkg`. */
function pluginOfModuleName(name) {
  if (typeof name !== 'string' || name.length === 0) return null;
  if (name.startsWith('@')) {
    const parts = name.split('/');
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : name;
  }
  return name.split('/')[0];
}

/** Drops secrets and machine-local values before a config block leaves the host. */
function configValue(value, depth = 0) {
  if (depth > MAX_CONFIG_DEPTH) return undefined;
  if (typeof value === 'string') {
    if (value.length > MAX_CONFIG_STRING) return undefined;
    return CONFIG_LOCAL_PATH.test(value.trim()) ? undefined : value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    return value.slice(0, MAX_CONFIG_ARRAY).map((item) => configValue(item, depth + 1)).filter((item) => item !== undefined);
  }
  if (value === null || typeof value !== 'object') return undefined;
  const result = {};
  for (const [key, item] of Object.entries(value).slice(0, MAX_CONFIG_KEYS)) {
    if (CONFIG_SECRET_KEY.test(key)) continue;
    const cleaned = configValue(item, depth + 1);
    if (cleaned !== undefined) result[key] = cleaned;
  }
  return result;
}

/** The install spec a remote bundle was installed from, if it reports one. */
function bundleInstallSource(bundle) {
  if (typeof bundle?.source === 'string' && bundle.source) return bundle.source;
  if (typeof bundle?.spec === 'string' && bundle.spec) return bundle.spec;
  return null;
}

function remoteInstallFailed(value) {
  return value?.ok === false || FAILED_APPLICATIONS.has(value?.result?.application);
}

/**
 * Installs one plugin on the remote Host and returns the raw response.
 *
 * DSH installs the package before it re-enables the plugin row. When the
 * previous version was removed in the same operation, the first enable can
 * still resolve the removed bundle and report `application: 'failed'` at stage
 * `enable` — the package is already on disk by then. One more install of the
 * same spec re-runs enable against the new package and succeeds, so that case
 * is retried once. Install-stage failures and pending build approvals are real
 * verdicts and are returned as they are.
 */
async function installRemotePlugin(getClient, { spec, approvedBuilds = null, retryEnableFailure = true }) {
  // The client is resolved per request: a plugin action can apply through HMR
  // and replace the connection between the failed attempt and the retry.
  const request = () => {
    const client = getClient();
    if (!client) throw error('UPGRADE_RUNTIME_UNAVAILABLE', 'The remote Host is no longer connected.');
    return client.post('/api/ssh-remote/plugins/install', {
      spec,
      requestId: randomUUID(),
      ...Array.isArray(approvedBuilds) && approvedBuilds.length > 0 ? { approvedBuilds: approvedBuilds.slice(0, 16) } : {},
    });
  };
  const response = await request();
  if (!retryEnableFailure || !remoteInstallFailed(response) || response?.result?.stage !== 'enable') return response;
  return request();
}

function cleanLocalReturnUrl(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || !['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname)) {
    throw new Error('localReturnUrl must be an HTTP(S) loopback URL.');
  }
  url.search = '';
  url.hash = '';
  url.username = '';
  url.password = '';
  return url.origin;
}

function activeControllerChannel(host, runtime) {
  return host?.channel ?? runtime.channel;
}

function isHealthy(entry) {
  return Boolean(entry?.health?.healthy && entry?.active !== false);
}

/** Bounds the automatic plugin alignment result before it leaves the service. */
function publicPluginAlignment(value) {
  if (!value || typeof value !== 'object') return null;
  const text = (input, max) => typeof input === 'string' ? input.slice(0, max) : null;
  const items = (Array.isArray(value.items) ? value.items : []).slice(0, 32).map((item) => {
    const name = text(item?.name, 256);
    if (!name) return null;
    const code = text(item?.error?.code, 64);
    return {
      name,
      fromVersion: text(item?.fromVersion, 128),
      toVersion: text(item?.toVersion, 128),
      ok: item?.ok === true,
      application: text(item?.application, 64),
      ...code ? { error: { code } } : {},
    };
  }).filter(Boolean);
  const skipped = (Array.isArray(value.skipped) ? value.skipped : []).slice(0, 32).map((item) => {
    const name = text(item?.name, 256);
    if (!name) return null;
    return { name, reason: text(item?.reason, 64) };
  }).filter(Boolean);
  const code = text(value?.error?.code, 64);
  return {
    ok: value.ok === true,
    items,
    skipped,
    restarted: value.restarted === true,
    ...code ? { error: { code } } : {},
  };
}

function sharingNeedsRestart(report) {
  const entries = [
    report,
    report?.official,
    report?.official?.result,
    report?.result,
    ...Array.isArray(report?.official?.items) ? report.official.items : [],
    ...Array.isArray(report?.items) ? report.items : [],
  ];
  return entries.some((entry) => entry?.restartRequired === true || entry?.application === 'restart-required');
}

function sharingSucceeded(report) {
  return report?.ok !== false && report?.official?.ok !== false && report?.localInventory?.ok !== false;
}

function safeErrorCode(cause, fallback = 'REMOTE_OPERATION_FAILED') {
  const code = publicError(cause)?.code;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/u.test(code) ? code : fallback;
}

function upgradeName(value) {
  if (typeof value !== 'string') return null;
  const name = value.trim();
  return name && name.length <= 256 && !/[\0\r\n]/u.test(name) ? name : null;
}

/** The package name a plain registry spec installs, or `null` for source specs. */
function registryPackageName(spec) {
  if (typeof spec !== 'string' || spec.length === 0 || REGISTRY_PROTOCOL_SPEC.test(spec)) return null;
  if (spec.startsWith('/') || LOCAL_SPEC_PATH.test(spec) || TARBALL_SPEC.test(spec) || UNSAFE_SPEC_URL.test(spec)) return null;
  const at = spec.lastIndexOf('@');
  if (at > 0) {
    const version = spec.slice(at + 1);
    if (!version || version.includes('/') || version.includes(':')) return null;
  }
  const name = at > 0 ? spec.slice(0, at) : spec;
  return name.includes('/') && !name.startsWith('@') ? null : name || null;
}

/**
 * The upgrade target for a remote bundle, or `null` when it must be skipped:
 * official packages follow the runtime, and source/credential specs never go
 * to the registry.
 */
function registryUpgradeName(bundle) {
  if (!bundle || typeof bundle !== 'object') return null;
  const name = upgradeName(bundle.name);
  if (!name) return null;
  if (bundle.official === true || name.startsWith('@deepseek-ai/')) return null;
  const spec = typeof bundle.installTarget?.spec === 'string' ? bundle.installTarget.spec : bundle.spec;
  if (typeof spec !== 'string' || registryPackageName(spec) !== name) {
    // A bundle without an explicit spec may still be a plain registry install
    // named after the package itself.
    if (typeof spec === 'string' && spec.length > 0) return null;
  }
  return name;
}

function mergeAssessment(preview) {
  const settings = (preview?.conflicts?.length ?? 0) > 0;
  const plugins = preview?.operations?.some((operation) => (operation.type === 'official-plugin'
    && operation.remotePresent && operation.wouldChange)
    || (operation.type === 'plugin' && operation.currentVersion && operation.wouldChange));
  return {
    requiresMerge: Boolean(settings || plugins),
    mergeReasons: [...settings ? ['remote-user-settings'] : [], ...plugins ? ['remote-plugin-state'] : []],
  };
}

function backupMetadata(value) {
  if (!value || typeof value.id !== 'string' || typeof value.path !== 'string' || typeof value.createdAt !== 'string') {
    throw error('REMOTE_BACKUP_FAILED', 'The remote backup response is missing its id, path, or creation time.');
  }
  return {
    id: value.id,
    path: value.path,
    createdAt: value.createdAt,
    profile: value.profile === 'web' ? 'web' : value.profile,
    ...Number.isSafeInteger(value.bytes) ? { bytes: value.bytes } : {},
  };
}

function browserResult(service, runtime, sync) {
  return {
    ok: true,
    host: service.publicConnection(runtime.hostId),
    browserUrl: runtime.host.browserUrl,
    ...sync ? { sync } : {},
  };
}

async function bounded(callback, { timeoutMs, onController }) {
  const controller = new AbortController();
  onController?.(controller);
  const timer = setTimeout(() => controller.abort(operationTimeout('The SSH Remote operation timed out.')), timeoutMs);
  timer.unref?.();
  try {
    const operation = callback(controller.signal);
    return await Promise.race([
      operation,
      new Promise((resolve, reject) => {
        const abort = () => reject(controller.signal.reason ?? operationCancelled(controller.signal));
        if (controller.signal.aborted) abort();
        else controller.signal.addEventListener('abort', abort, { once: true });
        operation.finally(() => controller.signal.removeEventListener('abort', abort)).catch(() => {});
      }),
    ]);
  } catch (value) {
    if (controller.signal.aborted && value?.code !== 'OPERATION_TIMEOUT') {
      throw controller.signal.reason ?? operationCancelled(controller.signal);
    }
    throw value;
  } finally {
    clearTimeout(timer);
    onController?.(null);
  }
}

/**
 * One SSH transport for a saved host. Every Web profile opened on that host
 * shares this channel, controller and port-forward set; only the lease,
 * gateway and RemoteHostConnection are per profile instance.
 */
export class HostSession extends EventEmitter {
  constructor(options) {
    super();
    this.log = options.logger ?? getLogger('ssh-remote.session');
    this.hostId = options.hostId;
    this.alias = options.alias;
    this.channel = null;
    this.controller = null;
    this.profiles = null;
    this.profilesError = null;
    this.operation = null;
    this.abort = null;
    this.reconnectTimer = null;
    this.reconnectAttempts = 0;
    this.starting = false;
    this.closing = false;
    this.closed = false;
    this.onChannelClose = (reason) => this.handleChannelClose(reason);
  }

  get connected() {
    // Guest transport: the SSH channel is the whole transport.
    return Boolean(this.channel && !this.channel.closed);
  }

  get busy() {
    return Boolean(this.operation || this.starting);
  }

  attachTransport(session) {
    const previous = this.channel;
    this.channel = session.channel;
    // Re-attaching the same channel (an in-place upgrade reuses it) must not
    // stack duplicate close handlers, and a replaced channel must no longer
    // clear the transport that replaced it.
    if (previous !== this.channel) {
      previous?.off('close', this.onChannelClose);
      this.channel.once('close', this.onChannelClose);
      if (previous && !previous.closed) {
        void previous.close().catch((cause) => {
          this.log.warn('failed to close replaced SSH channel', {
            event: 'channel.replace-close.failed', hostId: this.hostId, error: cause,
          });
        });
      }
    }
  }

  handleChannelClose(reason = {}) {
    const wasConnected = Boolean(this.controller);
    this.channel = null;
    this.controller = null;
    this.emit('channelClose', wasConnected, reason);
  }

  clearReconnect() {
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  async closeTransport() {
    const channel = this.channel;
    this.channel = null;
    this.controller = null;
    if (channel) {
      channel.off('close', this.onChannelClose);
      if (!channel.closed) {
        await channel.close().catch((cause) => {
          this.log.warn('failed to close SSH channel transport', {
            event: 'channel.close.failed', hostId: this.hostId, error: cause,
          });
        });
      }
    }
  }
}

export class SshRemoteService extends EventEmitter {
  constructor(options) {
    super();
    this.log = options.logger ?? getLogger('ssh-remote.service');
    this.store = options.store;
    this.localVersion = options.localVersion;
    this.localGuest = options.localGuest ?? null;
    this.localReturnUrl = cleanLocalReturnUrl(options.localReturnUrl);
    this.settings = options.settings;
    this.credentials = options.credentials;
    this.localBundles = options.localBundles ?? (async () => []);
    this.transport = 'guest';
    this.openGuestChannel = options.openGuestChannel ?? (async (options2) => {
      const module = await import('./ssh/connection.js');
      const channel = options2.channel ?? await module.connectSsh(options2.alias, {
        signal: options2.signal,
        interactive: options2.interactive,
        background: options2.background,
        authCallbacks: options2.authCallbacks,
        hostKeyVerifier: options2.hostKeyVerifier,
      });
      return { channel, controller: null };
    });
    // The profile on this machine that a foreign Host of the same name should
    // match. Falls back to the standard DSH home.
    this.localHome = options.localHome ?? (() => process.env.DSH_HOME ?? path.join(homedir(), '.dsh'));
    this.configEditor = options.configEditor ?? null;
    this.configSchemas = options.configSchemas ?? null;
    this.localSyncState = new Map();
    this.syncPolicy = options.syncPolicy ?? ((hostId, profileId) => this.localSyncState.get(`${hostId}:${profileId}`) ?? null);
    this.recordSyncState = options.recordSyncState ?? (async (hostId, profileId, update) => {
      const key = `${hostId}:${profileId}`;
      this.localSyncState.set(key, { ...(this.localSyncState.get(key) ?? {}), ...update });
    });
    this.listConfiguredSshHosts = options.listConfiguredSshHosts ?? (async (input) => {
      const module = await import('./ssh/hosts.js');
      return module.listConfiguredSshHosts(input);
    });
    this.shareLocalPlugins = options.shareLocalPlugins ?? (async (client, bundles) => {
      const module = await import('./plugin-share.js');
      return module.shareLocalPlugins(client, bundles);
    });
    this.uploadLocalPluginSnapshot = options.uploadLocalPluginSnapshot ?? (async (client, snapshot) => {
      const module = await import('./plugin-share.js');
      return module.uploadLocalPluginSnapshot(client, snapshot);
    });
    this.createRemoteBackup = options.createRemoteBackup ?? (async (client, profileId = DEFAULT_PROFILE_ID) => {
      const response = await client.post('/api/ssh-remote/sync/backup', { profile: profileId });
      if (response?.ok === false || !response?.backup) throw error('REMOTE_BACKUP_FAILED', 'The remote Host could not create a synchronization backup.');
      return response.backup;
    });
    this.interactions = options.interactions ?? new InteractionBroker();
    this.connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    this.syncTimeoutMs = options.syncTimeoutMs ?? DEFAULT_SYNC_TIMEOUT_MS;
    this.stopTimeoutMs = options.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS;
    // Remote plugin upgrades resolve npm `latest` locally; tests may inject a
    // plain resolver. Results are shared and cached for ten minutes.
    this.versionCache = options.versionCache ?? createLatestVersionCache({ fetch: options.fetch, ttlMs: options.versionTtlMs });
    this.latestVersion = options.latestVersion ?? ((name) => this.versionCache.latest(name));
    this.reconnectDelay = options.reconnectDelay ?? ((attempt) => Math.min(30_000, 1_000 * 2 ** (attempt - 1)));
    this.runtimes = new Map();
    this.sessions = new Map();
    this.profileRuntimesByHost = new Map();
    this.closingHosts = new WeakSet();
    // Multi-step remote changes are server-owned: one per host, detached from
    // the request that started them, refused while one is already running.
    this.operations = options.operations ?? new OperationGuard({
      onEvent: (value) => this.emit('operation', value),
    });
    this.autoConnectTimer = null;
    this.autoConnectStarted = false;
    this.autoConnectAttempts = new Set();
    this.closed = false;
    this.log.info('SSH Remote service created', {
      event: 'service.created',
      autoConnectOnStart: options.autoConnectOnStart !== false,
      hasLocalGuest: this.localGuest !== null,
      hasConfigEditor: this.configEditor !== null,
    });
    if (options.autoConnectOnStart !== false) this.autoConnectTimer = this.scheduleAutoConnectAll();
  }

  /** Background autoConnect for every saved record, never blocking service creation. */
  scheduleAutoConnectAll() {
    const timer = setTimeout(() => {
      this.autoConnectTimer = null;
      void this.autoConnectAll().catch((cause) => {
        this.log.error('auto-connect scheduling failed', { event: 'auto-connect.schedule.failed', error: cause });
      });
    }, 0);
    timer.unref?.();
    return timer;
  }

  /** Runs one server-owned operation; the guard refuses a second one per host. */
  async runOperation(hostId, kind, task) {
    const startedAt = Date.now();
    this.log.info('remote operation started', { event: 'operation.started', hostId, operation: kind });
    try {
      const result = await this.operations.run(hostId, kind, task);
      this.log.info('remote operation completed', {
        event: 'operation.completed', hostId, operation: kind, durationMs: Date.now() - startedAt,
      });
      return result;
    } catch (cause) {
      this.log.error('remote operation failed', {
        event: 'operation.failed', hostId, operation: kind, durationMs: Date.now() - startedAt, error: cause,
      });
      throw cause;
    }
  }

  /**
   * The per-host view state: phase, error, sync results, the port manager and
   * the connect mutex. The transport itself (channel, controller) lives on
   * the HostSession alone; the getters expose it here without a second copy
   * that can drift out of sync with the session that owns it.
   */
  runtime(hostId) {
    if (!this.runtimes.has(hostId)) {
      const service = this;
      this.runtimes.set(hostId, {
        hostId,
        phase: 'idle',
        host: null,
        get channel() { return service.sessions.get(hostId)?.channel ?? null; },
        get controller() { return service.sessions.get(hostId)?.controller ?? null; },
        operation: null,
        abort: null,
        reconnectTimer: null,
        reconnectAttempts: 0,
        error: null,
        sync: null,
        preview: null,
        portManager: null,
        portForwards: [],
        upgrade: null,
        latestDshVersion: null,
      });
    }
    return this.runtimes.get(hostId);
  }

  /** All opened Web profiles of a host, keyed by instanceId. */
  session(hostId) {
    if (!this.sessions.has(hostId)) {
      const record = this.store.require(hostId);
      const session = new HostSession({ hostId, alias: record.hostAlias, logger: this.log });
      // A dropped SSH channel must heal itself: the alternative is a panel that
      // silently stays disconnected and tabs whose forwarded port is gone.
      session.on('channelClose', (_connected, reason) => {
        const detail = reason?.error?.message ? ` ${reason.error.message}` : '';
        const uptime = Number.isFinite(reason?.uptimeMs) ? ` after ${Math.round(reason.uptimeMs / 1000)}s` : '';
        this.debugLog(`channel closed (${reason?.source ?? 'unknown'}) for ${hostId}${uptime}${detail}`);
        this.log.warn('SSH channel closed', {
          event: 'channel.closed', hostId,
          source: reason?.source ?? null,
          uptimeMs: Number.isFinite(reason?.uptimeMs) ? reason.uptimeMs : null,
          ...(reason?.error !== undefined ? { error: reason.error } : {}),
        });
        this.handleChannelLoss(hostId);
      });
      this.sessions.set(hostId, session);
    }
    return this.sessions.get(hostId);
  }

  async handleChannelLoss(hostId) {
    if (this.closed) return;
    const runtime = this.runtime(hostId);
    if (runtime.intentionalClose) return;
    if (runtime.reconnectTimer) return;
    // Forwards die with the channel; remember their ports so the tabs that are
    // already open keep the same local address after the reconnect.
    runtime.savedForwards = [...(runtime.knownForwards ?? [])];
    runtime.reconnectAttempts = 0;
    // A connection whose switch is on is a desired state, not a one-off action:
    // it is redialled even when no forward was holding the channel open.
    const autoConnect = this.wantsAutoConnect(this.store.get(hostId));
    if (!runtime.savedForwards.length && !autoConnect) {
      this.log.debug('channel loss has no reconnect policy', {
        event: 'channel.no-reconnect', hostId, autoConnect, savedForwards: 0,
      });
      return;
    }
    this.log.info('SSH channel lost; scheduling reconnect', {
      event: 'channel.reconnecting', hostId, autoConnect, savedForwards: runtime.savedForwards.length,
    });
    this.transition(runtime, 'reconnecting');
    this.scheduleGuestReconnect(hostId);
  }

  scheduleGuestReconnect(hostId) {
    const runtime = this.runtime(hostId);
    if (this.closed || !runtime.savedForwards) return;
    const attempt = runtime.reconnectAttempts + 1;
    runtime.reconnectAttempts = attempt;
    const delay = this.reconnectDelay(attempt);
    this.log.info('SSH reconnect scheduled', { event: 'reconnect.scheduled', hostId, attempt, delayMs: delay });
    runtime.reconnectTimer = setTimeout(async () => {
      runtime.reconnectTimer = null;
      if (this.closed) return;
      try {
        await this.connect(hostId, { background: true });
        this.log.info('SSH reconnect succeeded', { event: 'reconnect.succeeded', hostId, attempt });
        const saved = runtime.savedForwards ?? [];
        runtime.savedForwards = null;
        runtime.reconnectAttempts = 0;
        for (const forward of saved) {
          await addPortForward(this, hostId, {
            name: `restore-${forward.remotePort}`, remotePort: forward.remotePort, localPort: forward.localPort,
          }).catch((cause) => {
            this.log.warn('failed to restore SSH port forward after reconnect', {
              event: 'reconnect.forward-restore.failed', hostId, remotePort: forward.remotePort, localPort: forward.localPort, error: cause,
            });
          });
        }
        this.publish(hostId);
      } catch (cause) {
        if (this.closed) return;
        this.log.warn('SSH reconnect attempt failed', { event: 'reconnect.failed', hostId, attempt, error: cause });
        // A switched-on connection keeps trying for longer than a forward
        // restore: it is the state the user asked for, not a convenience.
        const attempts = this.wantsAutoConnect(this.store.get(hostId)) ? 20 : 6;
        if (attempt >= attempts) {
          runtime.savedForwards = null;
          this.transition(runtime, 'failed', cause);
          this.debugLog(`reconnect gave up for ${hostId} after ${attempt} attempt(s): ${cause?.code ?? ''}`);
          this.log.error('SSH reconnect gave up', { event: 'reconnect.gave-up', hostId, attempts: attempt, error: cause });
          return;
        }
        this.scheduleGuestReconnect(hostId);
      }
    }, delay);
    runtime.reconnectTimer.unref?.();
  }

  /** Refreshes the cached profile list; failures keep the previous cache. */
  /** Reads the newest bundled runtime for one host's target, if it is known. */
  /**
   * Public upgrade progress. `phase`, `step` and a safe error code only; the
   * fixed step values are mapped to localized copy by the client.
   */
  /** `done` is visible for one poll, then cleared so the row shows the new version. */
  /** Keeps the legacy single-host view pointed at the upgraded default Host. */

  /** Actions connect on demand instead of making the user find the toggle first. */

  async ensureConnected(hostId) {
    if (!this.session(hostId).connected) {
      await this.connect(hostId, { background: false });
      if (!this.session(hostId).connected) throw error('HOST_NOT_CONNECTED', 'The SSH host is not connected.');
    }
  }

  async ensureProfileTransport(hostId, { background = false } = {}) {
    const session = this.session(hostId);
    await this.ensureTransport(session, {
      interactive: !background,
      background,
      timeoutMs: this.connectTimeoutMs,
    });
    return session;
  }

  /** Lists Web profiles and the hosts opened for them on this SSH host. */
  async webList(hostId) {
    const record = this.store.require(hostId);
    const session = this.session(hostId);
    if (session.connected) await this.refreshGuestProfiles(session);
    const hosts = await this.guestProfileHosts(hostId);
    for (const host of hosts) {
      const counts = await this.planSyncCounts(hostId, host.profileId);
      host.syncPending = counts ? !counts.aligned : null;
      host.syncCounts = counts;
    }
    return {
      ok: true,
      profiles: session.profiles?.length ? session.profiles : defaultProfiles(),
      profilesSource: session.profiles?.length ? 'remote' : 'default',
      connected: session.connected,
      hosts,
      latestDshVersion: null,
      upgrade: null,
      hostAlias: record.hostAlias,
    };
  }

  /** Turns one live card into an attachable Host through a loopback forward. */
  async adoptGuestHost(hostId, card, { signal } = {}) {
    const existing = listPortForwards(this, hostId)
      .find((forward) => forward.state === 'active' && forward.remotePort === card.port && forward.remoteHost === '127.0.0.1');
    const forward = existing ?? await addPortForward(this, hostId, {
      name: `guest-${card.instanceId.slice(0, 8)}`,
      remotePort: card.port,
    });
    if (!forward || !Number.isInteger(forward.localPort) || forward.localPort < 1) {
      throw error('TUNNEL_FAILED', 'The port forward did not become active.');
    }
    // Remember the ports, not just the live forwards: when the channel drops the
    // forward objects are gone before the close handler runs.
    const known = (this.runtime(hostId).knownForwards ?? []).filter((item) => item.remotePort !== forward.remotePort);
    known.push({ remotePort: forward.remotePort, localPort: forward.localPort });
    this.runtime(hostId).knownForwards = known;
    return {
      ok: true,
      guest: true,
      instanceId: card.instanceId,
      profileId: card.profileId,
      profileName: card.profileId,
      pid: card.pid,
      port: card.port,
      state: 'running',
      url: forwardedUrl(card.url, forward.localPort),
    };
  }

  async localDshVersion() {
    try {
      return normalizeDshVersion(await this.localVersion());
    } catch (cause) {
      this.log.debug('local DSH version unavailable', { event: 'local-version.failed', error: cause });
      return null;
    }
  }

  async localGuestTarget() {
    try {
      const raw = typeof this.localGuest === 'function' ? await this.localGuest() : this.localGuest;
      if (!raw) return null;
      const version = normalizeDshVersion(raw.version);
      return version ? { ...raw, version } : null;
    } catch (cause) {
      this.log.debug('local Guest package unavailable', { event: 'local-guest.failed', error: cause });
      return null;
    }
  }

  /**
   * Aligns one running Host to the local DSH version. When the remote CLI is
   * older or newer than this machine's DSH, the exact local version is installed
   * into the CLI's npm prefix and the Host is replayed on the same command line.
   * A mismatched running Host is always restarted directly; progress is reported
   * before installing and before restarting so the launcher can explain the interruption.
   */
  async alignGuestHost(runtime, card, { signal, onProgress, targetVersion, guestPackage } = {}) {
    const report = typeof onProgress === 'function' ? onProgress : null;
    const channel = runtime.channel;
    if (!channel || channel.closed) return card;
    let interpreter = interpreterFromCard(card);
    if (!interpreter) {
      interpreter = await resolveGuestInterpreter(channel, { profileId: card.profileId, signal }).catch((cause) => {
        this.log.warn('failed to resolve remote interpreter for alignment', {
          event: 'guest-align.interpreter.failed', hostId: runtime.hostId, profileId: card.profileId, error: cause,
        });
        return null;
      });
    }
    if (interpreter && !interpreter.version) interpreter = { ...interpreter, version: await probeGuestDshVersion(channel, interpreter, { signal }) };
    if (!interpreter?.version) {
      report?.({ phase: 'opening' });
      return card;
    }
    const local = normalizeDshVersion(targetVersion) ?? await this.localDshVersion();
    if (!local) {
      report?.({ phase: 'opening' });
      return card;
    }
    const reported = normalizeDshVersion(card.dshVersion);
    const runningVersion = reported ?? interpreter.version;
    const cliStale = interpreter.version !== local;
    const guestTarget = normalizeDshVersion(guestPackage?.version);
    let installedGuest = null;
    let guestStale = false;
    let guestRunningOld = false;
    if (guestTarget) {
      installedGuest = await readRemoteGuestVersion(channel, card.profileId, { signal });
      const runningGuest = normalizeDshVersion(card.guestVersion) ?? installedGuest;
      guestStale = installedGuest !== guestTarget;
      guestRunningOld = runningGuest !== guestTarget;
    }
    if (!cliStale && runningVersion === local && !guestStale && !guestRunningOld) {
      this.log.debug('remote Host already aligned', {
        event: 'guest-align.skipped', hostId: runtime.hostId, profileId: card.profileId,
        dshVersion: local, guestVersion: guestTarget ?? undefined,
      });
      report?.({ phase: 'opening', version: local, ...(guestTarget ? { guestVersion: guestTarget } : {}) });
      return card;
    }
    if (cliStale) {
      this.log.info('aligning remote DSH CLI version', {
        event: 'guest-align.dsh.started', hostId: runtime.hostId, profileId: card.profileId,
        fromVersion: interpreter.version, toVersion: local,
      });
      await ensureGuestDshVersion(channel, { interpreter, localVersion: local }, { signal, onProgress: report });
      this.log.info('remote DSH CLI version aligned', {
        event: 'guest-align.dsh.completed', hostId: runtime.hostId, profileId: card.profileId, version: local,
      });
    }
    if (guestTarget && guestStale) {
      this.log.info('aligning remote Guest version', {
        event: 'guest-align.guest.started', hostId: runtime.hostId, profileId: card.profileId,
        fromVersion: installedGuest ?? undefined, toVersion: guestTarget,
      });
      await ensureRemoteGuestVersion(channel, {
        interpreter, profileId: card.profileId, targetVersion: guestTarget, source: guestPackage,
      }, { signal, onProgress: report });
      this.log.info('remote Guest version aligned', {
        event: 'guest-align.guest.completed', hostId: runtime.hostId, profileId: card.profileId, version: guestTarget,
      });
    }
    report?.({ phase: 'restarting', fromVersion: runningVersion, toVersion: local, ...(guestTarget ? { guestVersion: guestTarget } : {}) });
    const restarted = await this.restartDiscoveredCard(runtime, card, { signal });
    const { hosts } = await readRemoteHostCards(channel, { signal });
    const replacement = hosts.find((item) => item.instanceId === restarted.instanceId);
    if (!replacement) throw error('REMOTE_HOST_START_FAILED', 'The aligned Host card is no longer available.');
    const reportedAfter = normalizeDshVersion(replacement.dshVersion);
    if (reportedAfter && reportedAfter !== local) {
      throw error('REMOTE_DSH_ALIGN_FAILED', 'The restarted Host did not report the aligned DSH version.');
    }
    const reportedGuestAfter = normalizeDshVersion(replacement.guestVersion);
    if (guestTarget && reportedGuestAfter && reportedGuestAfter !== guestTarget) {
      throw error('REMOTE_GUEST_ALIGN_FAILED', 'The restarted Host did not report the aligned Guest version.');
    }
    report?.({ phase: 'opening', version: local, ...(guestTarget ? { guestVersion: guestTarget } : {}) });
    this.log.info('remote Host restarted for alignment', {
      event: 'guest-align.restarted', hostId: runtime.hostId, profileId: card.profileId,
      previousInstanceId: card.instanceId, instanceId: replacement.instanceId,
      dshVersion: local, guestVersion: guestTarget ?? undefined,
    });
    return replacement;
  }

  /**
   * The guest path for opening a profile: adopt a Host that already reports
   * itself, or start one with the remote machine's own `dsh`. Before either,
   * align the remote DSH CLI to this machine's exact version and restart a
   * running Host when needed. Returns null when no remote interpreter exists.
   */
  async guestProfileHost(hostId, profileId, { signal, reuseOnly = false, onProgress } = {}) {
    const report = typeof onProgress === 'function' ? onProgress : null;
    const runtime = this.runtime(hostId);
    if (!runtime.channel || runtime.channel.closed) return null;
    const local = await this.localDshVersion();
    const guestPackage = await this.localGuestTarget();
    const guestTarget = guestPackage?.version ?? null;
    report?.({ phase: 'checking', targetVersion: local, ...(guestTarget ? { targetGuestVersion: guestTarget } : {}) });
    this.log.debug('resolving remote Web profile Host', {
      event: 'guest-profile.resolve.started', hostId, profileId, dshVersion: local ?? undefined, guestVersion: guestTarget ?? undefined,
    });
    const { hosts } = await readRemoteHostCards(runtime.channel, { signal }).catch((cause) => {
      this.log.warn('failed to read remote Host cards', {
        event: 'guest-profile.cards.failed', hostId, profileId, error: cause,
      });
      return { hosts: [] };
    });
    const candidates = hosts.filter((card) => card.profileId === profileId && card.supervised !== true);
    if (candidates.length) {
      const alive = await filterLivePids(runtime.channel, candidates.map((card) => card.pid), { signal });
      const live = candidates.filter((card) => alive.has(card.pid))
        .sort((left, right) => Date.parse(right.startedAt) - Date.parse(left.startedAt))[0];
      if (live) {
        const aligned = await this.alignGuestHost(runtime, live, { signal, onProgress: report, targetVersion: local, guestPackage });
        return this.adoptGuestHost(hostId, aligned, { signal });
      }
    }
    if (reuseOnly) return null;
    const interpreter = await resolveGuestInterpreter(runtime.channel, { profileId, signal }).catch((cause) => {
      this.log.warn('failed to resolve remote interpreter', {
        event: 'guest-profile.interpreter.failed', hostId, profileId, error: cause,
      });
      return null;
    });
    if (!interpreter?.version) return null;
    let alignedInterpreter = interpreter;
    if (local) {
      const aligned = await ensureGuestDshVersion(runtime.channel, { interpreter, localVersion: local }, { signal, onProgress: report });
      alignedInterpreter = aligned.interpreter;
    }
    if (guestPackage) {
      await ensureRemoteGuestVersion(runtime.channel, {
        interpreter: alignedInterpreter, profileId, targetVersion: guestPackage.version, source: guestPackage,
      }, { signal, onProgress: report });
    }
    report?.({ phase: 'starting', version: alignedInterpreter.version ?? local, ...(guestTarget ? { guestVersion: guestTarget } : {}) });
    // The started Host only needs a valid absolute cwd; DSH keeps all profile
    // state under its own DSH_HOME, so /tmp is a safe neutral choice.
    await startGuestHost(runtime.channel, { interpreter: alignedInterpreter, profileId, workspace: '/tmp' }, { signal });
    const card = await waitForProfileCard(runtime.channel, { profileId }, { signal });
    if (!card) throw error('REMOTE_HOST_START_FAILED', 'The Host did not report itself after starting.');
    report?.({ phase: 'opening', version: alignedInterpreter.version ?? local, ...(guestTarget ? { guestVersion: guestTarget } : {}) });
    return this.adoptGuestHost(hostId, card, { signal });
  }

  /** Opens or reuses the single healthy Host of one Web profile. */
  async webOpen(hostId, { profileId = DEFAULT_PROFILE_ID, profileName, signal, reuseOnly = false, onProgress } = {}) {
    this.log.info('opening remote Web Host', { event: 'web.open.started', hostId, profileId });
    await this.ensureConnected(hostId);
    const id = normalizeProfileId(profileId);
    this.store.require(hostId);
    if (this.closed) throw error('SERVICE_DISPOSED', 'The SSH Remote service is disposed.');
    const profiles = this.sessions.get(hostId)?.profiles;
    const known = profiles?.find((profile) => profile.id === id);
    if (profiles?.length && (!known || known.web !== true)) {
      throw error('PROFILE_NOT_WEB', 'The selected profile is not a Web profile.', { profileId: id });
    }
    const hostRuntime = this.runtime(hostId);
    if (!hostRuntime.channel || hostRuntime.channel.closed) {
      throw error('HOST_NOT_CONNECTED', 'The SSH host is not connected.');
    }
    const guest = await this.guestProfileHost(hostId, id, { signal, reuseOnly, onProgress });
    if (guest) {
      this.log.info('remote Web Host ready', {
        event: 'web.open.completed', hostId, profileId: id, instanceId: guest.instanceId, port: guest.port,
      });
      return guest;
    }
    throw error('REMOTE_HOST_START_FAILED', 'No remote dsh was found to start this Web Host.', { profileId: id });
  }

  /** The controller-managed start path, kept as the fallback until it is removed. */
  /** Returns the private Guest URL only for a Host this manager already holds. */
  /**
   * Hosts on the remote machine that were not started by this manager. The
   * cards are read over SSH; only validated ones are returned, and never with
   * their authenticated URL.
   */
  async discoveredHosts(hostId, { signal } = {}) {
    return this.withTransportRetry(hostId, () => this.discoveredHostsOnce(hostId, { signal }));
  }

  async discoveredHostsOnce(hostId, { signal } = {}) {
    this.store.require(hostId);
    const runtime = this.runtime(hostId);
    if (!runtime.channel || runtime.channel.closed) {
      throw error('HOST_NOT_CONNECTED', 'The SSH host is not connected.');
    }
    const { hosts, skipped } = await readRemoteHostCards(runtime.channel, { signal });
    // A Host that already has a profile row must not show up again under
    // "other hosts"; supervised cards are controller leftovers, and a card can
    // outlive its process when the Host is killed.
    const managed = new Set((await this.guestProfileHosts(hostId, { signal }))
      .map((host) => host.instanceId).filter(Boolean));
    const candidates = hosts.filter((card) => card.supervised !== true && !managed.has(card.instanceId));
    const alive = await filterLivePids(runtime.channel, candidates.map((card) => card.pid), { signal });
    return {
      ok: true,
      hosts: candidates.filter((card) => alive.has(card.pid)).map(publicHost),
      skipped: [...skipped, ...hosts.filter((card) => card.supervised === true).map((card) => ({ instanceId: card.instanceId, code: 'HOST_CARD_SUPERVISED' }))],
    };
  }

  /** Shared guard: the card must exist, be alive, and not be controller-managed. */
  async requireDiscoveredCard(hostId, instanceId, signal) {
    await this.ensureConnected(hostId);
    const runtime = this.runtime(hostId);
    if (!runtime.channel || runtime.channel.closed) {
      throw error('HOST_NOT_CONNECTED', 'The SSH host is not connected.');
    }
    if (typeof instanceId !== 'string' || !/^[a-f0-9]{32}$/u.test(instanceId)) {
      throw error('INVALID_REQUEST', 'instanceId is required.');
    }
    const { hosts } = await readRemoteHostCards(runtime.channel, { signal });
    const card = hosts.find((host) => host.instanceId === instanceId);
    if (!card || card.supervised === true) {
      throw error('REMOTE_INSTANCE_UNAVAILABLE', 'The discovered Host is no longer available.');
    }
    const alive = await filterLivePids(runtime.channel, [card.pid], { signal });
    if (!alive.has(card.pid)) throw error('REMOTE_INSTANCE_UNAVAILABLE', 'The discovered Host is no longer running.');
    return { runtime, card };
  }

  /** Stops a reported Host by signalling its process after the card check. */
  async stopDiscovered(hostId, { instanceId } = {}) {
    return this.runOperation(hostId, 'stop', (signal) => this.stopDiscoveredOnce(hostId, { instanceId, signal }));
  }

  async stopDiscoveredOnce(hostId, { instanceId, signal } = {}) {
    await this.ensureConnected(hostId);
    this.store.require(hostId);
    const { runtime, card } = await this.requireDiscoveredCard(hostId, instanceId, signal);
    const stopped = await terminateRemoteProcess(runtime.channel, card.pid, { signal });
    if (!stopped) throw error('REMOTE_OPERATION_FAILED', 'The discovered Host did not stop.');
    return { ok: true, instanceId: card.instanceId, profileId: card.profileId, stopped: true };
  }

  /**
   * Restarts a reported Host with its own command line. The card carries argv
   * and cwd, so the replacement is exactly what the user started — no guessed
   * runtime, no controller involvement.
   */
  async restartDiscovered(hostId, { instanceId } = {}) {
    return this.runOperation(hostId, 'restart', (signal) => this.restartDiscoveredOnce(hostId, { instanceId, signal }));
  }

  async restartDiscoveredOnce(hostId, { instanceId, signal } = {}) {
    await this.ensureConnected(hostId);
    this.store.require(hostId);
    const { runtime, card } = await this.requireDiscoveredCard(hostId, instanceId, signal);
    return this.restartDiscoveredCard(runtime, card, { signal });
  }

  /** Stops and replays one already-validated card. */
  async restartDiscoveredCard(runtime, card, { signal } = {}) {
    const stopped = await terminateRemoteProcess(runtime.channel, card.pid, { signal });
    if (!stopped) throw error('REMOTE_OPERATION_FAILED', 'The discovered Host did not stop.');
    const spawned = await respawnRemoteProcess(runtime.channel, { argv: card.argv, cwd: card.cwd, port: card.port }, { signal });
    if (!spawned) throw error('REMOTE_OPERATION_FAILED', 'The discovered Host command could not be started.');
    const replacement = await waitForReplacementCard(runtime.channel, {
      hostKey: card.hostKey, profileId: card.profileId, previousInstanceId: card.instanceId,
    }, { signal });
    if (!replacement) throw error('REMOTE_OPERATION_FAILED', 'The discovered Host did not come back.');
    return {
      ok: true,
      instanceId: replacement.instanceId,
      previousInstanceId: card.instanceId,
      profileId: replacement.profileId,
      pid: replacement.pid,
      port: replacement.port,
    };
  }

  /**
   * Brings a reported Host's profile in line with this machine using the remote
   * `dsh` the Host was started with — no bundled runtime, no controller.
   * Only missing plugins and genuine upgrades are installed; a newer remote
   * plugin, a local path spec, and Desktop-only packages are left alone.
   */
  /**
   * A dropped transport surfaces as SSH_EXEC_FAILED in the middle of a read or
   * a sync. Reconnect once and retry before showing the user an error.
   */
  async withTransportRetry(hostId, run) {
    try {
      return await run();
    } catch (cause) {
      const transient = new Set([
        'SSH_EXEC_FAILED', 'SSH_CONNECTION_FAILED', 'SSH_CHANNEL_FAILED', 'SSH_SFTP_FAILED', 'SSH_UPLOAD_FAILED',
      ]);
      if (!transient.has(cause?.code)) throw cause;
      this.log.warn('transient SSH transport failure; reconnecting once', {
        event: 'transport.retry', hostId, code: cause?.code ?? null, error: cause,
      });
      await this.session(hostId).closeTransport().catch((closeCause) => {
        this.log.warn('closing failed SSH transport before retry failed', {
          event: 'transport.retry.close.failed', hostId, error: closeCause,
        });
      });
      this.transition(this.runtime(hostId), 'reconnecting');
      await this.connect(hostId, { background: true }).catch((connectCause) => {
        this.log.warn('SSH reconnect before retry failed', { event: 'transport.retry.reconnect.failed', hostId, error: connectCause });
      });
      return run();
    } finally {
    }
  }

  async syncDiscovered(hostId, { instanceId } = {}) {
    this.log.info('syncing discovered remote Host', { event: 'sync.discovered.started', hostId, instanceId });
    return this.runOperation(hostId, 'sync', (signal) =>
      this.withTransportRetry(hostId, () => this.syncDiscoveredOnce(hostId, { instanceId, signal })));
  }

  /** Entry-id -> plugin package name from the live Loader configuration editor. */
  localPluginOwners() {
    const owners = {};
    try {
      const editor = typeof this.configEditor === 'function' ? this.configEditor() : this.configEditor;
      if (typeof editor?.entries === 'function') {
        for (const entry of editor.entries()) {
          if (typeof entry?.options?.id === 'string' && typeof entry?.options?.name === 'string') {
            owners[entry.options.id] = entry.options.name;
          }
        }
      }
    } catch (cause) {
      this.log.debug('manual sync could not read plugin owners', { event: 'sync.discovered.owners.failed', error: cause });
    }
    return owners;
  }

  async localConfigSchemas() {
    if (typeof this.configSchemas === 'function') return await this.configSchemas();
    if (this.configSchemas && typeof this.configSchemas === 'object') return this.configSchemas;
    const editor = typeof this.configEditor === 'function' ? this.configEditor() : this.configEditor;
    const settings = typeof this.settings === 'function' ? this.settings() : this.settings;
    return collectConfigSchemas({ configEditor: editor, settings });
  }

  /**
   * Manual "sync and update" uses the same model as automatic sync: Desktop
   * phase -> schema-aware patch projection -> transactional remote apply.
   */
  async syncDiscoveredOnce(hostId, { instanceId, signal } = {}) {
    await this.ensureConnected(hostId);
    this.store.require(hostId);
    const { runtime, card } = await this.requireDiscoveredCard(hostId, instanceId, signal);
    const home = this.localHome() ?? process.env.DSH_HOME ?? path.join(homedir(), '.dsh');
    const owners = this.localPluginOwners();
    const [desktop, schemas] = await Promise.all([
      readDesktopState({ home, credentials: this.credentials ?? null, extraOwners: owners }),
      this.localConfigSchemas(),
    ]);
    const interpreter = restartArgvFromCard(card);
    if (!interpreter?.node || !interpreter?.dsh) {
      throw error('REMOTE_HOST_START_FAILED', 'The Host card does not carry a usable interpreter.');
    }
    const targetState = await readRemoteTargetState(runtime.channel, { profileId: card.profileId, interpreter, signal });
    const existing = (await Promise.resolve(this.syncPolicy(hostId, card.profileId))) ?? {};
    const whitelist = Array.isArray(existing.whitelist) ? existing.whitelist : defaultWhitelist();
    const autoIncompatible = existing.autoIncompatible ?? {};
    const rejectedConfig = (existing.rejectedConfig ?? [])
      .map((item) => typeof item === 'string' ? item : item?.id).filter((id) => typeof id === 'string');
    const known = [...new Set([...Object.keys(desktop.dependencies ?? {}), ...(targetState.knownPlugins ?? [])])];
    const credentialOwners = collectCredentialOwners({
      whitelist, owners, knownPlugins: known, patchText: desktop.patchText,
      knownRefs: Object.keys(desktop.credentials ?? {}),
    });
    const projection = buildTargetProjection({
      desktop, target: targetState, whitelist, owners,
      autoIncompatible, rejectedConfig, configSchemas: schemas,
      managedCredentials: existing.managedCredentials ?? [], credentialOwners,
      credentialFingerprints: existing.credentialFingerprints ?? {},
      desktopCredentialFingerprints: null,
    });
    let restarted = null;
    let restartFailed = false;
    let restartError = null;
    const applied = await applyRemoteProjection(runtime.channel, {
      profileId: card.profileId, interpreter, targetState, plan: projection, signal,
      restartHost: async () => {
        try {
          restarted = await this.restartDiscoveredCard(runtime, card, { signal });
          return restarted;
        } catch (cause) {
          restartFailed = true;
          restartError = publicError(cause);
          throw cause;
        }
      },
    });
    const ok = applied.ok === true;
    const failureMessage = ok ? '' : safeMessage(applied.error ?? '');
    const dropped = Array.isArray(applied.droppedConfig) ? applied.droppedConfig : [];
    const items = projection.plugins.install.map((entry) => ({
      name: entry.name, spec: entry.spec, reason: entry.reason, ok, detail: failureMessage,
    }));
    const config = {
      appended: ok && projection.patch.changed
        ? projection.patch.changedIds.filter((id) => !dropped.includes(id) && !projection.patch.removed.includes(id))
        : [],
      backup: applied.backup ?? null,
      error: ok ? null : (failureMessage || 'remote sync failed'),
      skipped: projection.patch.exclusions,
      ignored: dropped,
      dropped,
    };
    const preferences = { synced: [], unchanged: [], failed: [] };
    const changed = ok && applied.profileChanged === true;
    if (ok) {
      try {
        const record = this.store.get(hostId);
        if (record) this.store.markSynced(hostId);
        const rejectedMap = new Map((existing.rejectedConfig ?? []).map((item) => [item.id, item]));
        for (const id of applied.rejectedConfig ?? []) {
          const entry = parsePatchEntries(desktop.patchText).find((row) => row.id === id);
          rejectedMap.set(id, { id, hash: entry ? digest(entry.block) : '', reason: 'rejected-by-host' });
        }
        for (const [id, item] of rejectedMap) {
          const entry = parsePatchEntries(desktop.patchText).find((row) => row.id === id);
          if (!entry || digest(entry.block) !== item.hash) rejectedMap.delete(id);
        }
        const nextManaged = projection.credentials.nextManaged ?? existing.managedCredentials ?? [];
        const nextFingerprints = { ...(existing.credentialFingerprints ?? {}) };
        if (!applied.credentialError) {
          for (const ref of nextManaged) {
            if (desktop.credentials?.[ref] !== undefined) nextFingerprints[ref] = digest(`${ref}\u0000${desktop.credentials[ref]}`);
          }
        }
        await Promise.resolve(this.recordSyncState(hostId, card.profileId, {
          rejectedConfig: [...rejectedMap.values()],
          managedCredentials: nextManaged,
          credentialFingerprints: nextFingerprints,
          autoIncompatible: existing.autoIncompatible ?? {},
        })).catch((cause) => {
          this.log.warn('failed to persist manual sync policy state', {
            event: 'sync.discovered.state.failed', hostId, profileId: card.profileId, error: cause,
          });
        });
      } catch (cause) {
        this.log.warn('failed to record remote sync timestamp', {
          event: 'sync.discovered.timestamp.failed', hostId, profileId: card.profileId, error: cause,
        });
      }
    }
    this.log.info('remote discovered Host sync finished', {
      event: 'sync.discovered.finished', hostId, profileId: card.profileId, ok,
      pluginsInstalled: ok ? items.length : 0,
      pluginsFailed: ok ? 0 : items.length,
      configChanged: projection.patch.changed, preferencesSynced: 0,
      restarted: restarted ? true : false, changed,
    });
    if (!ok) {
      this.log.warn('manual remote sync returned an error', {
        event: 'sync.discovered.failed', hostId, profileId: card.profileId,
        error: applied.error, credentialError: applied.credentialError ?? null,
      });
    }
    return {
      ok,
      profileId: card.profileId,
      items,
      skipped: projection.patch.exclusions,
      config,
      preferences,
      restarted: restarted ? { instanceId: restarted.instanceId, pid: restarted.pid, port: restarted.port } : null,
      ...restartFailed ? { restartFailed: true, restartError } : {},
      ...ok ? {} : { error: failureMessage || 'remote sync failed' },
      changed,
    };
  }

  /**
   * Opens one discovered Host through a loopback forward: the card's URL is
   * rewritten onto the local port so the page keeps its token and its origin
   * shape. Repeated attaches reuse an existing forward for the same port.
   */
  async attachDiscovered(hostId, { instanceId, signal, onProgress } = {}) {
    this.log.info('attaching discovered remote Host', { event: 'discovered.attach.started', hostId, instanceId });
    const report = typeof onProgress === 'function' ? onProgress : null;
    this.store.require(hostId);
    const runtime = this.runtime(hostId);
    if (!runtime.channel || runtime.channel.closed) {
      throw error('HOST_NOT_CONNECTED', 'The SSH host is not connected.');
    }
    const local = await this.localDshVersion();
    const guestPackage = await this.localGuestTarget();
    const guestTarget = guestPackage?.version ?? null;
    report?.({ phase: 'checking', targetVersion: local, ...(guestTarget ? { targetGuestVersion: guestTarget } : {}) });
    if (typeof instanceId !== 'string' || !/^[a-f0-9]{32}$/u.test(instanceId)) {
      throw error('INVALID_REQUEST', 'instanceId is required.');
    }
    const { hosts } = await readRemoteHostCards(runtime.channel, { signal });
    const found = hosts.find((host) => host.instanceId === instanceId);
    if (!found || found.supervised === true) throw error('REMOTE_INSTANCE_UNAVAILABLE', 'The discovered Host is no longer running.');
    const alive = await filterLivePids(runtime.channel, [found.pid], { signal });
    if (!alive.has(found.pid)) throw error('REMOTE_INSTANCE_UNAVAILABLE', 'The discovered Host is no longer running.');
    const card = await this.alignGuestHost(runtime, found, { signal, onProgress: report, targetVersion: local, guestPackage });
    const existing = listPortForwards(this, hostId)
      .find((forward) => forward.state === 'active' && forward.remotePort === card.port && forward.remoteHost === '127.0.0.1');
    const forward = existing ?? await addPortForward(this, hostId, {
      name: `workspace-host-${card.instanceId.slice(0, 8)}`,
      remotePort: card.port,
    });
    if (!forward || !Number.isInteger(forward.localPort) || forward.localPort < 1) {
      throw error('TUNNEL_FAILED', 'The port forward did not become active.');
    }
    // Remember the ports, not just the live forwards: when the channel drops the
    // forward objects are gone before the close handler runs.
    const known = (this.runtime(hostId).knownForwards ?? []).filter((item) => item.remotePort !== forward.remotePort);
    known.push({ remotePort: forward.remotePort, localPort: forward.localPort });
    this.runtime(hostId).knownForwards = known;
    const attached = {
      ok: true,
      instanceId: card.instanceId,
      profileId: card.profileId,
      url: forwardedUrl(card.url, forward.localPort),
      forwardId: forward.id,
    };
    this.log.info('discovered remote Host attached', {
      event: 'discovered.attach.completed', hostId, instanceId: card.instanceId, profileId: card.profileId,
      localPort: forward.localPort, remotePort: card.port,
    });
    return attached;
  }

  async webAttach(hostId, { instanceId } = {}) {
    this.log.info('attaching stored remote Web Host', { event: 'web.attach.started', hostId, instanceId });
    await this.ensureConnected(hostId);
    this.store.require(hostId);
    if (typeof instanceId !== 'string' || instanceId.length === 0) {
      throw error('INVALID_REQUEST', 'instanceId is required.');
    }
    const source = this.runtime(hostId);
    if (!source.channel || source.channel.closed) throw error('HOST_NOT_CONNECTED', 'The SSH host is not connected.');
    const { hosts } = await readRemoteHostCards(source.channel, {}).catch((cause) => {
      this.log.warn('failed to read remote Host cards while attaching', {
        event: 'web.attach.cards.failed', hostId, error: cause,
      });
      return { hosts: [] };
    });
    const card = hosts.find((item) => item.instanceId === instanceId && item.supervised !== true);
    if (card) {
      const alive = await filterLivePids(source.channel, [card.pid], {});
      if (alive.has(card.pid)) {
        const attached = await this.adoptGuestHost(hostId, card, {});
        this.log.info('stored remote Web Host attached', {
          event: 'web.attach.completed', hostId, instanceId: card.instanceId, profileId: card.profileId, port: card.port,
        });
        return attached;
      }
    }
    throw error('REMOTE_INSTANCE_UNAVAILABLE', 'The requested Web Host is not running.', { instanceId });
  }

  /** Confirms one known instance is still healthy for its profile. */
  /**
   * Finds the profile of a remote instance this manager does not hold yet.
   * The controller scopes every list to one profile, so each known profile is
   * queried; unknown instances stay unavailable rather than being guessed.
   */
  publicWebHost(runtime) {
    const host = runtime.host;
    if (!host || host.closed) throw error('REMOTE_INSTANCE_UNAVAILABLE', 'The Web Host is not connected.');
    const url = host.browserUrl;
    if (typeof url !== 'string' || !url) throw error('REMOTE_INSTANCE_UNAVAILABLE', 'The Web Host did not expose a local URL.');
    return {
      ok: true,
      instanceId: host.instanceId,
      profileId: runtime.profileId,
      profileName: runtime.profileName,
      url,
      state: runtime.phase,
    };
  }

  /** Stops one profile Host; other profile Hosts of the same SSH connection stay up. */
  /** Stops a guest-started Host by signalling the process behind its card. */
  async stopGuestHost(hostId, instanceId) {
    this.log.info('stopping remote Host', { event: 'host.stop.started', hostId, instanceId });
    const source = this.runtime(hostId);
    if (source.channel && !source.channel.closed) {
      const { hosts } = await readRemoteHostCards(source.channel, {}).catch((cause) => {
        this.log.warn('failed to read remote Host cards while stopping a Host', {
          event: 'host.stop.cards.failed', hostId, instanceId, error: cause,
        });
        return { hosts: [] };
      });
      const card = hosts.find((item) => item.instanceId === instanceId && item.supervised !== true);
      if (card) {
        const stopped = await terminateRemoteProcess(source.channel, card.pid, {});
        if (!stopped) throw error('REMOTE_OPERATION_FAILED', 'The Host did not stop.');
        this.log.info('remote Host stopped', { event: 'host.stop.completed', hostId, instanceId: card.instanceId, profileId: card.profileId });
        return { ok: true, instanceId: card.instanceId, profileId: card.profileId, stopped: true };
      }
    }
    throw error('REMOTE_INSTANCE_UNAVAILABLE', 'The requested Web Host is not managed by this manager.', { instanceId });
  }

  webStop(hostId, { instanceId } = {}) {
    this.store.require(hostId);
    if (typeof instanceId !== 'string' || instanceId.length === 0) {
      return Promise.reject(error('INVALID_REQUEST', 'instanceId is required.'));
    }
    return this.ensureConnected(hostId).then(() => this.stopGuestHost(hostId, instanceId));
  }

  /**
   * Starts upgrading one remote Web Host: when a newer bundled runtime exists
   * for its target it is installed on the shared channel and the Host is
   * replaced, then non-official registry plugins are raised to npm `latest`.
   * Returns immediately; progress is polled through status/web-list.
   */
  /**
   * Approves the recorded pending build scripts and retries the plugin
   * upgrade. Approvals are applied per plugin, because the remote installer
   * rejects approvals that are no longer pending for that plugin.
   */
  /**
   * Raises every installed non-official registry plugin to npm `latest`
   * without rolling back per-plugin failures. A single `restart-required`
   * result restarts the upgraded Host once, at the end.
   */
  /**
   * Non-official registry plugins whose npm `latest` is newer than the
   * installed one. `null` means the Host could not be read.
   */
  /** Cached, non-blocking "are remote plugins behind npm" probe for the row. */
  /** Shareable local plugins that the remote profile has installed too. */
  /** Config blocks of the given plugins, read from the local profile. */
  /** Settings namespaces that belong to the given plugins. */
  /**
   * Pushes the configuration of the plugins this upgrade touched: their config
   * entries and their settings namespaces. Only plugins in `names` are sent, so
   * unrelated local configuration never reaches the remote profile.
   */
  /**
   * Installs one planned plugin on the remote profile. A plugin that replaces
   * an existing version is removed first; the old version is restored when the
   * replacement fails, so the profile is never left without the plugin.
   */
  /**
   * Uploads the local plugin snapshot the remote plugin page lists as "local".
   * The snapshot lives in the remote Host's memory, so a replaced or restarted
   * Host starts with an empty list until the manager sends it again. A failure
   * here never blocks the connection: the remote page just has no local list.
   */
  async ensureTransport(session, options = {}) {
    if (session.connected) return session;
    this.debugLog(`transport: begin for ${session.hostId}`);
    if (session.operation) return session.operation;
    const record = this.store.require(session.hostId);
    const preferredVersion = await this.localVersion().catch((cause) => {
      this.debugLog(`transport: localVersion failed ${cause?.code ?? ''}`);
      this.log.warn('failed to read local DSH version for transport', {
        event: 'transport.local-version.failed', hostId: session.hostId, error: cause,
      });
      return null;
    });
    this.debugLog(`transport: localVersion=${String(preferredVersion).slice(0, 24)}`);
    const interactive = options.interactive !== false && options.background !== true;
    const promise = bounded((signal) => this.openSessionTransport(session, record, {
      version: preferredVersion,
      interactive,
      background: options.background === true,
      signal,
    }), {
      timeoutMs: options.timeoutMs ?? this.connectTimeoutMs,
      onController: (controller) => { session.abort = controller; },
    });
    session.operation = promise;
    try {
      const done = await promise;
      this.debugLog(`transport: ok for ${session.hostId}`);
      return done;
    } catch (cause) {
      this.debugLog(`transport: failed ${cause?.code ?? ''} ${String(cause?.message ?? cause).slice(0, 120)}`);
      this.log.error('SSH transport establishment failed', {
        event: 'transport.failed', hostId: session.hostId, phase: session.phase,
        interactive, background: options.background === true, error: cause,
      });
      throw cause;
    } finally {
      if (session.operation === promise) session.operation = null;
      session.abort = null;
    }
  }

  async openSessionTransport(session, record, options) {
    const { interactive, background, signal } = options;
    const opened = await this.openGuestChannel({
      alias: record.hostAlias,
      interactive,
      background,
      signal,
      authCallbacks: authenticationCallbacks(this.interactions, session.hostId),
      hostKeyVerifier: interactiveHostKeyVerifier(this.interactions, session.hostId),
    });
    signal.throwIfAborted();
    if (session.closed) {
      await opened.channel.close().catch((cause) => {
        this.log.warn('failed to close SSH channel opened for a closed session', {
          event: 'transport.channel-close.failed', hostId: session.hostId, error: cause,
        });
      });
      throw operationCancelled(signal);
    }
    session.attachTransport(opened);
    this.publish(session.hostId);
    return session;
  }

  publicConnection(hostId) {
    const record = this.store.require(hostId);
    const runtime = this.runtime(hostId);
    const session = this.sessions.get(hostId);
    const channel = session?.channel ?? null;
    const config = channel && !channel.closed && channel.config?.alias === record.hostAlias ? channel.config : null;
    return {
      ...record,
      // Publish only display fields, never proxy commands or authentication material.
      hostName: config?.hostname ?? null,
      port: config?.port ?? null,
      user: config?.user ?? null,
      identityFiles: [...config?.identityFiles ?? []],
      phase: runtime.phase,
      instanceId: runtime.host?.instanceId ?? null,
      remoteVersion: runtime.host?.version ?? record.lastServerVersion ?? null,
      dshVersion: runtime.host?.version ?? record.lastServerVersion ?? null,
      remoteBuildId: runtime.host?.buildId ?? null,
      latestDshVersion: null,
      upgrade: null,
      pluginAlignment: null,
      connected: Boolean(session?.connected),
      // The multi-step operation currently holding this host, if any; the
      // client uses it to explain why a row is busy.
      operation: this.operations.runningOperation(hostId),
      error: runtime.error ?? null,
      sync: runtime.sync,
      reconnectAttempts: runtime.reconnectAttempts,
      portForwards: runtime.portManager?.list() ?? runtime.portForwards ?? [],
      profiles: [],
      autoConnect: record.autoConnect === true,
    };
  }

  /** Detailed transport diagnostics: structured debug record plus legacy plain trace. */
  debugLog(message, fields = {}) {
    this.log.debug(message, { event: 'transport.trace', ...fields });
    this.log.trace?.(message);
  }

  publish(hostId) {
    if (!this.store.get(hostId)) return;
    this.emit('connection', this.publicConnection(hostId));
  }

  transition(runtime, phase, cause = null) {
    runtime.phase = phase;
    runtime.error = cause ? publicError(cause) : null;
    this.publish(runtime.hostId);
  }

  async status() {
    const runtimes = this.store.list().map((record) => this.runtime(record.id));
    const connections = runtimes.map((runtime) => this.publicConnection(runtime.hostId));
    const phase = PHASE_PRIORITY.find((candidate) => connections.some((connection) => connection.phase === candidate)) ?? 'idle';
    return {
      ok: true,
      role: 'manager',
      phase,
      dshVersion: await this.localVersion(),
      localReturnUrl: this.localReturnUrl,
      connections,
    };
  }

  async sshHosts({ query = '' } = {}) {
    const hosts = await this.listConfiguredSshHosts();
    const needle = String(query).trim().toLowerCase();
    return {
      ok: true,
      hosts: needle ? hosts.filter((host) => [host.alias, host.hostName, host.user]
        .some((value) => typeof value === 'string' && value.toLowerCase().includes(needle))) : hosts,
    };
  }

  async upsert(input) {
    const requestedId = input.id ?? input.hostId;
    const existing = requestedId ? this.store.get(requestedId) : input.hostAlias ? this.store.byAlias(input.hostAlias) : undefined;
    if (existing && ACTIVE_PHASES.has(this.runtime(existing.id).phase)
      && (input.hostAlias ?? existing.hostAlias) !== existing.hostAlias) {
      throw error('HOST_BUSY', 'Disconnect the SSH host before changing its alias.');
    }
    const record = await this.store.upsert(input);
    const runtime = this.runtime(record.id);
    runtime.preview = null;
    this.log.info('SSH connection record saved', {
      event: 'connection.saved', hostId: record.id, created: !existing, autoConnect: record.autoConnect === true,
    });
    this.publish(record.id);
    if (record.autoConnect === true && !existing?.autoConnect) {
      this.autoConnectAttempts.delete(record.id);
      this.scheduleAutoConnect(record.id);
    } else if (record.autoConnect !== true && existing?.autoConnect === true) {
      this.autoConnectAttempts.delete(record.id);
      await this.disconnect(record.id);
    }
    return { ok: true, host: this.publicConnection(record.id) };
  }

  /**
   * Background initial connection for records saved with autoConnect=true.
   * Attempts are deduplicated per record so a slow startup cannot stack
   * repeated logins; toggling autoConnect back on makes the record eligible.
   */
  /**
   * The switch is the only source of truth: an explicit `false` keeps the
   * connection down, because the user turned it off. Records that never carried
   * the field read as `true` from the record schema's default.
   */
  wantsAutoConnect(record) {
    return record?.autoConnect === true;
  }

  scheduleAutoConnect(hostId) {
    if (this.closed || !this.store.get(hostId)) return;
    if (this.autoConnectAttempts.has(hostId)) return;
    this.autoConnectAttempts.add(hostId);
    const timer = setTimeout(() => {
      if (this.closed || !this.store.get(hostId)) return;
      const record = this.store.get(hostId);
      if (!record || !this.wantsAutoConnect(record)) return;
      const runtime = this.runtime(hostId);
      if (runtime.operation || runtime.host) return;
      this.connect(hostId, { background: true }).catch((cause) => {
        this.debugLog(`auto-connect failed for ${hostId}: ${cause?.code ?? ''} ${String(cause?.message ?? cause).slice(0, 200)}`);
        this.log.error('auto-connect failed', { event: 'auto-connect.failed', hostId, error: cause });
      });
    }, 0);
    timer.unref?.();
  }

  async autoConnectAll() {
    if (this.closed) return { ok: true, attempted: 0 };
    this.autoConnectStarted = true;
    const records = this.store.list().filter((record) => this.wantsAutoConnect(record));
    for (const record of records) this.scheduleAutoConnect(record.id);
    this.debugLog(`auto-connect: ${records.length} record(s) scheduled`);
    return { ok: true, attempted: this.autoConnectAttempts.size };
  }

  async remove(hostId) {
    this.store.require(hostId);
    await this.disconnect(hostId);
    const removed = await this.store.remove(hostId);
    this.runtimes.delete(hostId);
    this.profileRuntimesByHost.delete(hostId);
    this.sessions.delete(hostId);
    this.autoConnectAttempts.delete(hostId);
    this.emit('removed', { hostId, removed });
    this.log.info('SSH connection record removed', { event: 'connection.removed', hostId });
    return { ok: true, removed };
  }

  clearReconnect(runtime) {
    clearTimeout(runtime.reconnectTimer);
    runtime.reconnectTimer = null;
  }

  connect(hostId, { background = false, profileId = DEFAULT_PROFILE_ID } = {}) {
    const runtime = this.runtime(hostId);
    if (runtime.operation) return runtime.operation;
    this.clearReconnect(runtime);
    const promise = bounded((signal) => this.performConnect(runtime, {
      background,
      profileId: normalizeProfileId(profileId),
      signal,
    }), {
      timeoutMs: this.connectTimeoutMs,
      onController: (controller) => { runtime.abort = controller; },
    }).catch((cause) => {
      if (cause?.code === 'OPERATION_TIMEOUT' && runtime.phase !== 'failed') this.transition(runtime, 'failed', cause);
      this.log.error('SSH connect failed', { event: 'connect.failed', hostId, background, error: cause });
      throw cause;
    });
    runtime.operation = promise;
    return promise.finally(() => {
      if (runtime.operation === promise) runtime.operation = null;
    });
  }

  interactiveOptions(runtime, background, signal) {
    return {
      signal,
      interactive: !background,
      background,
      hostId: runtime.hostId,
      authCallbacks: authenticationCallbacks(this.interactions, runtime.hostId),
      hostKeyVerifier: interactiveHostKeyVerifier(this.interactions, runtime.hostId),
    };
  }

  /**
   * Removes what the old controller transport left on the remote machine:
   * bundled runtimes, instance records, leases and logs. Refuses while a
   * controller-managed Host is still running — its supervisor owns that.
   */
  async cleanupRemoteRuntime(hostId) {
    return this.runOperation(hostId, 'cleanup', (signal) => this.cleanupRemoteRuntimeOnce(hostId, { signal }));
  }

  async cleanupRemoteRuntimeOnce(hostId, { signal } = {}) {
    await this.ensureConnected(hostId);
    this.store.require(hostId);
    const runtime = this.runtime(hostId);
    if (!runtime.channel || runtime.channel.closed) {
      throw error('HOST_NOT_CONNECTED', 'The SSH host is not connected.');
    }
    const { hosts } = await readRemoteHostCards(runtime.channel, { signal }).catch((cause) => {
      this.log.warn('failed to list remote Host cards during cleanup', {
        event: 'cleanup.cards.failed', hostId, error: cause,
      });
      return { hosts: [] };
    });
    const alive = await filterLivePids(runtime.channel, hosts.filter((card) => card.supervised === true).map((card) => card.pid), { signal })
      .catch((cause) => {
        this.log.warn('failed to verify remote Host processes during cleanup', {
          event: 'cleanup.pids.failed', hostId, error: cause,
        });
        return new Set();
      });
    if (alive.size > 0) {
      throw error('REMOTE_RUNTIME_IN_USE', 'A controller-managed Host is still running; stop it before cleaning up.');
    }
    const sizeRun = await runtime.channel.exec({
      command: 'sh',
      args: ['-c', 'du -sk "$HOME/.dsh/ssh-remote" 2>/dev/null | cut -f1'],
      signal,
    }).catch((cause) => {
      this.log.debug('remote runtime size probe failed', { event: 'cleanup.size.failed', hostId, error: cause });
      return { stdout: '' };
    });
    const kilobytes = Number(String(sizeRun.stdout).trim()) || 0;
    const removed = await runtime.channel.exec({
      command: 'sh',
      args: ['-c', 'cd "$HOME/.dsh/ssh-remote" 2>/dev/null || exit 0; rm -rf servers instances locks logs tmp; printf "%s\\n" "$HOME/.dsh/ssh-remote"'],
      signal,
    });
    if (removed.code !== 0) throw error('REMOTE_RUNTIME_CLEANUP_FAILED', 'The remote runtime directory could not be cleaned up.');
    return { ok: true, freedBytes: kilobytes * 1024, root: String(removed.stdout).trim() || null };
  }

  /** Guest transport: open the SSH channel and stop there — no runtime, no controller. */
  async performConnect(runtime, options) {
    return this.performGuestConnect(runtime, options);
  }

  async performGuestConnect(runtime, { signal, background = false } = {}) {
    const startedAt = Date.now();
    this.debugLog(`guest-connect: start ${runtime.hostId}`);
    this.log.info('SSH connect started', { event: 'connect.started', hostId: runtime.hostId, background });
    // Guest transport only opens the SSH channel; "installing" belonged to the
    // removed bundled-runtime era and misdescribed this step to the user.
    this.transition(runtime, 'connecting');
    try {
      const session = await this.ensureProfileTransport(runtime.hostId, { background });
      this.debugLog(`guest-connect: transport ready ${runtime.hostId}`);
      signal?.throwIfAborted?.();
      this.transition(runtime, 'connected');
      this.log.info('SSH connect completed', {
        event: 'connect.completed', hostId: runtime.hostId, background, durationMs: Date.now() - startedAt,
      });
      return { ok: true, host: this.publicConnection(runtime.hostId), browserUrl: null };
    } catch (cause) {
      this.transition(runtime, 'failed', cause);
      this.log.error('SSH connect failed', {
        event: 'connect.failed', hostId: runtime.hostId, background, durationMs: Date.now() - startedAt, error: cause,
      });
      throw cause;
    }
  }

  /** Web profiles the remote machine declares, read from its profile manifests. */
  async refreshGuestProfiles(session) {
    try {
      const listed = await session.channel.exec({
        command: 'sh',
        args: ['-c', 'ls -1 "$HOME/.dsh/profiles" 2>/dev/null || true'],
        maxStdoutBytes: 64 * 1024,
      });
      const ids = String(listed.stdout).split('\n').map((line) => line.trim())
        .filter((line) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(line)).slice(0, 64);
      const profiles = [];
      for (const id of ids) {
        const manifest = await session.channel.exec({
          command: 'sh',
          args: ['-c', `cat "$HOME/.dsh/profiles/${id}/package.json" 2>/dev/null || true`],
          maxStdoutBytes: 256 * 1024,
        }).catch((cause) => {
          this.log.debug('failed to read remote profile manifest', {
            event: 'profiles.manifest.failed', hostId: session.hostId, profileId: id, error: cause,
          });
          return { stdout: '' };
        });
        let bundles = [];
        try {
          const value = JSON.parse(String(manifest.stdout));
          bundles = Array.isArray(value?.dsh?.profile?.bundles) ? value.dsh.profile.bundles : [];
        } catch (cause) {
          this.log.debug('remote profile manifest is not valid JSON', {
            event: 'profiles.manifest.invalid', hostId: session.hostId, profileId: id, error: cause,
          });
          continue;
        }
        if (!bundles.includes('@deepseek-ai/dsh-web-app')) continue;
        profiles.push({ id, name: id, web: true });
      }
      session.profiles = profiles.length ? profiles : null;
    } catch (cause) {
      this.log.warn('failed to refresh remote Web profiles', {
        event: 'profiles.refresh.failed', hostId: session.hostId, error: cause,
      });
      session.profiles = session.profiles ?? null;
    }
    return session.profiles ?? null;
  }

  /**
   * How much a Host is behind this machine: installable plugins and appendable
   * patch entries. Read-only, so the row can hide the sync action when aligned.
   */
  async planSyncCounts(hostId, profileId, { signal } = {}) {
    const runtime = this.runtime(hostId);
    if (!runtime.channel || runtime.channel.closed) return null;
    try {
      const home = this.localHome() ?? process.env.DSH_HOME ?? path.join(homedir(), '.dsh');
      const owners = this.localPluginOwners();
      const schemas = await this.localConfigSchemas();
      const [desktop, remoteDependencies, remotePatch] = await Promise.all([
        readDesktopState({ home, credentials: null, extraOwners: owners }),
        readRemoteProfileDependencies(runtime.channel, profileId, { signal }),
        readRemoteProfilePatch(runtime.channel, profileId, { signal }),
      ]);
      const existing = (await Promise.resolve(this.syncPolicy(hostId, profileId))) ?? {};
      const whitelist = Array.isArray(existing.whitelist) ? existing.whitelist : defaultWhitelist();
      const autoIncompatible = existing.autoIncompatible ?? {};
      const rejectedConfig = (existing.rejectedConfig ?? []).filter((item) => {
        if (typeof item === 'string') return true;
        const entry = parsePatchEntries(desktop.patchText ?? '').find((row) => row.id === item.id);
        return entry && digest(entry.block) === item.hash;
      }).map((item) => typeof item === 'string' ? item : item?.id).filter((id) => typeof id === 'string');
      const targetState = {
        dependencies: remoteDependencies, bundles: [], patchText: remotePatch,
        credentials: {}, knownPlugins: Object.keys(remoteDependencies),
      };
      const projection = buildTargetProjection({
        desktop: { ...desktop, credentials: {} },
        target: targetState, whitelist, owners, autoIncompatible, rejectedConfig,
        configSchemas: schemas,
      });
      const plugins = projection.plugins.install.length;
      const config = projection.patch.changed ? projection.patch.changedIds.length : 0;
      const unsupported = projection.exclusions.filter((item) => item.scope === 'config'
        && ['unsupported-config-schema', 'unsupported-config-field', 'rejected-by-host'].includes(item.reason)).length;
      return { plugins, config, unsupported, aligned: plugins === 0 && config === 0 };
    } catch (cause) {
      this.log.debug('failed to compute remote sync counts', {
        event: 'sync-count.failed', hostId, profileId, error: cause,
      });
      return null;
    }
  }

  /** One running row per profile, built from the Host cards. */
  async guestProfileHosts(hostId, { signal } = {}) {
    const runtime = this.runtime(hostId);
    if (!runtime.channel || runtime.channel.closed) return [];
    const { hosts } = await readRemoteHostCards(runtime.channel, { signal }).catch((cause) => {
      this.log.warn('failed to read remote Host cards for profile listing', {
        event: 'guest-profile.hosts.failed', hostId, error: cause,
      });
      return { hosts: [] };
    });
    if (!hosts.length) return [];
    const alive = await filterLivePids(runtime.channel, hosts.map((card) => card.pid), { signal }).catch((cause) => {
      this.log.warn('failed to verify remote Host processes', {
        event: 'guest-profile.pids.failed', hostId, error: cause,
      });
      return new Set();
    });
    const byProfile = new Map();
    for (const card of hosts) {
      if (!alive.has(card.pid)) continue;
      const current = byProfile.get(card.profileId);
      if (!current || Date.parse(card.startedAt) > Date.parse(current.startedAt)) byProfile.set(card.profileId, card);
    }
    return [...byProfile.values()].sort((left, right) => left.profileId.localeCompare(right.profileId)).map((card) => ({
      instanceId: card.instanceId,
      profileId: card.profileId,
      profileName: card.profileId,
      pid: card.pid,
      port: card.port,
      state: 'running',
      phase: 'running',
      health: { healthy: true, connected: true, hostAlive: true, supervisorAlive: false },
      views: 0,
      dshVersion: null,
      connected: true,
    }));
  }

  async disconnect(hostId) {
    const runtime = this.runtime(hostId);
    this.store.require(hostId);
    this.log.info('disconnecting SSH host', { event: 'disconnect.started', hostId, phase: runtime.phase });
    runtime.intentionalClose = true;
    this.clearReconnect(runtime);
    this.interactions.cancelHost(hostId);
    runtime.abort?.abort(operationCancelled());
    const session = this.sessions.get(hostId);
    if (session) {
      session.clearReconnect();
      session.abort?.abort(operationCancelled());
    }
    if (session) await this.closeSession(session);
    runtime.reconnectAttempts = 0;
    runtime.sync = null;
    runtime.preview = null;
    runtime.intentionalClose = false;
    this.transition(runtime, 'idle');
    this.log.info('SSH host disconnected', { event: 'disconnect.completed', hostId });
    return { ok: true, host: this.publicConnection(hostId) };
  }

  async closeSession(session) {
    session.closed = true;
    session.clearReconnect();
    session.abort?.abort(operationCancelled());
    await session.closeTransport();
    this.sessions.delete(session.hostId);
  }

  /**
   * Stops one remote Host and opens a replacement on the same shared channel
   * and controller. Profile Hosts use the profile runtime bookkeeping; the
   * default Web Host also updates the stored connection record.
   */
  async stop(hostId, { instanceId } = {}) {
    const runtime = this.runtime(hostId);
    const record = this.store.require(hostId);
    if (runtime.operation) throw error('HOST_BUSY', 'Wait for the current host operation to finish before stopping it.');
    const targetId = instanceId ?? runtime.host?.instanceId ?? record.lastInstanceId;
    if (!targetId) throw error('REMOTE_INSTANCE_UNAVAILABLE', 'No remote instance is recorded for this host.');
    const result = await this.stopGuestHost(hostId, targetId);
    await this.store.clearInstance(hostId).catch((cause) => {
      this.log.warn('failed to clear stored remote instance after stop', {
        event: 'host.stop.clear-instance.failed', hostId, instanceId: targetId, error: cause,
      });
    });
    runtime.host = null;
    runtime.phase = 'idle';
    this.publish(hostId);
    this.log.info('remote Host stopped and runtime cleared', { event: 'host.stop.cleared', hostId, instanceId: targetId });
    return { ...result, host: this.publicConnection(hostId) };
  }

  listPorts(hostId) {
    this.store.require(hostId);
    return listPortForwards(this, hostId);
  }

  addPort(hostId, input) {
    this.store.require(hostId);
    return addPortForward(this, hostId, input);
  }

  removePort(hostId, id) {
    this.store.require(hostId);
    return removePortForward(this, hostId, id);
  }

  async close() {
    this.closed = true;
    this.log.info('closing SSH Remote service', { event: 'service.closing', sessions: this.sessions.size, runtimes: this.runtimes.size });
    clearTimeout(this.autoConnectTimer);
    this.operations.close();
    for (const session of [...this.sessions.values()]) {
      session.clearReconnect();
      session.abort?.abort(operationCancelled());
      await session.closeTransport();
    }
    this.sessions.clear();
    for (const runtime of this.runtimes.values()) {
      this.clearReconnect(runtime);
      this.interactions.cancelHost(runtime.hostId);
      runtime.abort?.abort(operationCancelled());
      if (runtime.channel && !runtime.channel.closed) {
        await runtime.channel.close().catch((cause) => {
          this.log.warn('failed to close SSH channel during service shutdown', {
            event: 'service.close.channel.failed', hostId: runtime.hostId, error: cause,
          });
        });
      }
    }
    this.removeAllListeners();
    this.log.info('SSH Remote service closed', { event: 'service.closed' });
  }
}
