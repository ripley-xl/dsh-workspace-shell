import { randomUUID } from 'node:crypto'; import { promises as nodeFs } from 'node:fs';
import path from 'node:path'; import { StringDecoder } from 'node:string_decoder';
import { createRequire } from 'node:module'; import { readTuiDeclaration, tuiAdapter, tuiEnvironment, tuiPackageName } from './tui-adapters.js';
import { parseCommandLine } from './command-line.js'; import { isNewerVersion } from './registry.js';
import { listHostCards } from './host-discovery.js';
import { getLogger } from './logging.js';

const log = getLogger('workspace-shell.local-runtimes');

const WEB_BUNDLE = '@deepseek-ai/dsh-web-app'; const requireGuest = createRequire(import.meta.url);
// The guest Host package provides the profile patch every Web Guest runs. A
// profile that cannot resolve it still starts; its Guest pages simply lack the
// guest Client.
const WEB_CWD_PATCH = (() => {
  try { return path.join(path.dirname(requireGuest.resolve('dsh-workspace-guest/package.json')), 'cordis.patch.yml'); } catch { return null; }
})(); const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const MAX_PACKAGE_BYTES = 1024 * 1024, MAX_VERSION_BYTES = 64 * 1024, MAX_WEB_LINE_BYTES = 64 * 1024, MAX_TERMINAL_WRITE_BYTES = 64 * 1024;
const DEFAULT_TERMINAL_BYTES = 1024 * 1024, MAX_RETAINED_RUNTIMES = 128, MAX_ACTIVE_RUNTIMES = 16;
// A Web Host that restarts itself disappears for a moment; the record waits for
// the replacement's card before it settles on `exited`.
const RESTART_POLL_MS = 500, RESTART_WAIT_MS = 20_000; const ACTIVE_PHASES = new Set(['starting', 'running', 'stopping', 'restarting']);
// Catalog ids for Hosts discovered through their card rather than spawned here.
const DISCOVERED_PREFIX = 'host:'; const ERRORS = {
  INVALID_INPUT: 'The request is invalid.', PROFILE_NOT_FOUND: 'The requested profile is unavailable.', CURRENT_PROFILE_USE_LOCAL: 'Use the current local workspace directly.',
  INDEPENDENT_HOST_CONFIRMATION_REQUIRED: 'Confirm that no independent Host is running for this profile.', PROFILE_HOST_CONFLICT: 'Another managed Host is already active for this profile.',
  RUNTIME_NOT_FOUND: 'The requested runtime does not exist.', RUNTIME_OWNER_MISMATCH: 'Only the runtime owner may perform this operation.', RUNTIME_NOT_ACTIVE: 'The runtime is not active.',
  CLI_VERSION_CHECK_FAILED: 'The CLI version check failed.', WEB_STARTUP_FAILED: 'The Web Host did not provide a valid loopback URL.', TUI_NOT_INSTALLED: 'The TUI package is not installed for this profile.',
  TUI_PROFILE_CONFLICT: 'The profile declares more than one terminal UI.', OPERATION_CANCELLED: 'The operation was cancelled.', STARTUP_TIMEOUT: 'The runtime startup timed out.',
  SERVICE_DISPOSED: 'The runtime service is disposed.', RUNTIME_STOP_FAILED: 'The runtime did not exit cleanly.', RUNTIME_ID_CONFLICT: 'The runtime identifier is already in use.',
  RUNTIME_LIMIT_REACHED: 'Too many active runtimes.', PROFILE_CANDIDATE_INVALID: 'An invalid profile candidate was ignored.', UPGRADE_BUSY: 'Another upgrade is already running for this Host.',
  UPGRADE_UNSUPPORTED_PROFILE: 'This profile is not supported for the local upgrade.', UPGRADE_PROFILE_UNAVAILABLE: 'The profile directory is unavailable.', UPGRADE_REGISTRY_UNAVAILABLE: 'The npm registry is unavailable.',
  UPGRADE_NPM_FAILED: 'The global DSH installation failed.', UPGRADE_INSTALL_FAILED: 'The plugin install failed.', UPGRADE_VALIDATION_FAILED: 'The profile configuration could not be validated.',
  UPGRADE_BACKUP_FAILED: 'The profile files could not be backed up.', UPGRADE_RESTORE_FAILED: 'The profile files could not be restored.', UPGRADE_RUNTIME_UNAVAILABLE: 'The running Host could not be stopped.', UPGRADE_PLUGIN_FAILED: 'A plugin could not be installed.',
}; const CLI_VERSION_OUTPUT = /^[vV]?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u;
const DEFAULT_VERSION_CHECK_TTL_MS = 10 * 60 * 1000;

function fail(code) { throw failure(code); }
function failure(code) { const error = new Error(ERRORS[code] ?? ERRORS.INVALID_INPUT); error.code = code; error.safe = true; return error; }
function safe(error, fallback = 'INVALID_INPUT') { return error?.safe === true ? error : failure(fallback); }
function throwIfAborted(signal) { if (signal?.aborted) throw failure('OPERATION_CANCELLED'); }
function identifier(value, label) { if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(value)) fail(label === 'profile' ? 'PROFILE_NOT_FOUND' : 'INVALID_INPUT'); return value; }
function absolute(value, label = 'INVALID_INPUT') { if (typeof value !== 'string' || value.includes('\0') || /[\r\n]/u.test(value) || !path.isAbsolute(value)) fail(label); return value; }
function contained(root, target) { const relative = path.relative(root, target); return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative)); }
function dimensions(cols, rows) { if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1 || cols > 1000 || rows > 500) fail('INVALID_INPUT'); return { cols, rows }; }
function bundleSpecName(value) { if (typeof value !== 'string') return null; return value === WEB_BUNDLE || value.startsWith(`${WEB_BUNDLE}@`) ? WEB_BUNDLE : tuiPackageName(value); }
function candidates(manifest) {
  const declared = manifest?.dsh?.profile?.bundles;
  const values = Array.isArray(declared) ? declared : declared && typeof declared === 'object' ? Object.keys(declared) : [];
  return { web: values.map((value) => bundleSpecName(typeof value === 'string' ? value : value?.name ?? value?.package ?? value?.spec)).filter(Boolean).includes(WEB_BUNDLE), ...readTuiDeclaration(manifest) };
}
function publicExit(outcome) { return { exitCode: typeof outcome?.exitCode === 'number' ? outcome.exitCode : null, signal: typeof outcome?.signal === 'string' ? outcome.signal : null }; }
async function ignoreStream(stream) {
  try { for await (const _ of stream) void _; } catch {
    // Process output is private and is never returned or logged.
  }
}
async function collectText(stream, maxBytes, code) {
  if (!stream) return '';
  const decoder = new StringDecoder('utf8'); let text = '', bytes = 0;
  for await (const chunk of stream) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk); bytes += buffer.byteLength;
    if (bytes > maxBytes) fail(code); text += decoder.write(buffer);
  }
  return text + decoder.end();
}
function webEnvironment(home, hostKey) {
  const env = {
    DSH_HOME: home,
    // Binds the Host card this process publishes to the exact Shell record.
    DSH_WORKSPACE_HOST_KEY: hostKey,
    DSH_TUI_BACKEND: undefined, DSH_TUI_WORKSPACE_TARGET: undefined, DSH_TUI_DISABLE_TERMINAL_IMAGES: undefined, DSH_TUI_DISABLE_EXTENDED_KEYS: undefined,
  };
  for (const key of Object.keys(process.env)) if (key.startsWith('DSH_TUI_')) env[key] = undefined;
  return env;
}
function validateWebUrl(value) {
  let url; try { url = new URL(value); } catch { fail('WEB_STARTUP_FAILED'); }
  const port = Number(url.port);
  if (url.protocol !== 'http:' || !LOOPBACK_HOSTS.has(url.hostname) || url.username || url.password || !url.port || !Number.isInteger(port) || port < 1 || port > 65535) fail('WEB_STARTUP_FAILED');
  return url.href;
}
function notify(record) {
  const event = { runtimeId: record.id, firstSeq: record.firstSeq, nextSeq: record.nextSeq, phase: record.phase };
  for (const listener of [...record.listeners]) {
    try { listener(event); } catch {
      // Observers cannot break terminal cleanup or other listeners.
    }
  }
}
function appendTerminal(record, data) {
  if (!data) return;
  let part = '', bytes = 0; const flush = () => {
    if (!part) return;
    const chunkBytes = Buffer.byteLength(part, 'utf8');
    record.chunks.push({ seq: ++record.nextSeq, data: part, bytes: chunkBytes }); record.bytes += chunkBytes; part = ''; bytes = 0;
  };
  for (const character of data) {
    const size = Buffer.byteLength(character, 'utf8'); if (bytes + size > MAX_WEB_LINE_BYTES) flush(); part += character; bytes += size;
  }
  flush();
  while (record.chunks.length && record.bytes > record.maxBytes) {
    const excess = record.bytes - record.maxBytes, first = record.chunks[0];
    if (first.bytes <= excess) { record.chunks.shift(); record.bytes -= first.bytes; record.truncatedFirstSeq = null; }
    else {
      let index = 0, removed = 0;
      for (const character of first.data) { if (removed >= excess) break; removed += Buffer.byteLength(character, 'utf8'); index += character.length; }
      first.data = first.data.slice(index); first.bytes -= removed; record.bytes -= removed; record.truncatedFirstSeq = first.seq;
    }
    record.firstSeq = record.chunks[0]?.seq ?? record.nextSeq + 1;
  }
  notify(record);
}
async function consumeTerminal(record, stream) {
  const decoder = new StringDecoder('utf8'); try {
    for await (const chunk of stream) appendTerminal(record, decoder.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    appendTerminal(record, decoder.end());
  } catch (error) {
    log.debug('terminal output stream ended with an error', {
      event: 'runtime.terminal-stream.failed', runtimeId: record.id, profileId: record.profileId, error,
    });
    // The exit metadata remains available without exposing stream errors.
  }
}

export function createLocalRuntimeService(options) {
  const subprocess = options?.subprocess, profileContext = options?.profileContext, currentDshVersion = options?.currentDshVersion, upgrades = options?.upgrades;
  const versionCheckTtlMs = options?.versionCheckTtlMs ?? DEFAULT_VERSION_CHECK_TTL_MS, expectedTuiVersion = options?.expectedTuiVersion ?? '0.18.0', expectedPiTuiVersion = options?.expectedPiTuiVersion ?? '0.5.5';
  const cliCommand = options?.cliCommand ?? 'dsh', startupTimeoutMs = options?.startupTimeoutMs ?? 30_000, graceMs = options?.graceMs ?? 8_000, terminalBytes = options?.terminalBytes ?? DEFAULT_TERMINAL_BYTES;
  // Host discovery is injected so tests can supply cards without touching
  // `<DSH_HOME>/workspace-hosts`.
  const hostDiscovery = options?.hostDiscovery ?? { listHostCards }, restartPollMs = options?.restartPollMs ?? RESTART_POLL_MS, restartWaitMs = options?.restartWaitMs ?? RESTART_WAIT_MS;
  const fs = { readdir: options?.fs?.readdir ?? nodeFs.readdir, readFile: options?.fs?.readFile ?? nodeFs.readFile, realpath: options?.fs?.realpath ?? nodeFs.realpath, stat: options?.fs?.stat ?? nodeFs.stat, lstat: options?.fs?.lstat ?? nodeFs.lstat };
  const timers = { setTimeout: options?.timers?.setTimeout ?? setTimeout, clearTimeout: options?.timers?.clearTimeout ?? clearTimeout }, makeId = options?.idFactory ?? randomUUID;
  if (!subprocess || !profileContext || typeof expectedTuiVersion !== 'string' || !expectedTuiVersion || typeof expectedPiTuiVersion !== 'string' || !expectedPiTuiVersion) fail('INVALID_INPUT');
  if (currentDshVersion !== undefined && typeof currentDshVersion !== 'string' && typeof currentDshVersion !== 'function') fail('INVALID_INPUT');
  if (upgrades !== undefined && ['check', 'start', 'state'].some((key) => typeof upgrades?.[key] !== 'function')) fail('INVALID_INPUT');
  if (typeof hostDiscovery?.listHostCards !== 'function') fail('INVALID_INPUT');
  for (const key of ['dir', 'home', 'cwd']) absolute(profileContext[key]);
  if (![startupTimeoutMs, graceMs, terminalBytes, restartPollMs, restartWaitMs].every((v) => Number.isInteger(v) && v >= 1) || !Number.isInteger(versionCheckTtlMs) || versionCheckTtlMs < 0) fail('INVALID_INPUT');
  const profilesHome = path.resolve(profileContext.home), currentDirectory = path.resolve(profileContext.dir), profilesRoot = path.join(profilesHome, 'profiles');
  const records = new Map(); let disposed = false, disposePromise = null, versionPromise = null, versionController = null, cwdPromise = null;
  const checks = new Map(), suppressedUpgrades = new Set(); let currentVersionCache = { at: 0, value: null };
  const hostsOf = (listed) => Array.isArray(listed?.hosts) ? listed.hosts : []; const listCards = () => hostDiscovery.listHostCards({ home: profilesHome });
  const safeCards = async () => { try { return hostsOf(await listCards()); } catch { return null; } };
  const findCard = (hosts, record, requireUrl = false) => hosts.find((host) => host && host.hostKey === record.id && Number.isInteger(host.pid) && host.pid !== record.pid && (!requireUrl || typeof host.url === 'string')) ?? null;
  async function realDirectory(value) {
    const directory = await fs.realpath(value);
    if (!await fs.stat(directory).then((info) => info.isDirectory())) fail('INVALID_INPUT');
    return directory;
  }
  async function verifiedCwd() { cwdPromise ??= realDirectory(profileContext.cwd); return cwdPromise; }
  async function readJson(file, maxBytes, code) {
    const info = await fs.stat(file); if (!info.isFile() || info.size > maxBytes) fail(code);
    try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { fail(code); }
  }
  async function readPackage(directory) {
    const root = await realDirectory(directory), manifestPath = await fs.realpath(path.join(root, 'package.json')); if (!contained(root, manifestPath)) fail('PROFILE_NOT_FOUND');
    const manifest = await readJson(manifestPath, MAX_PACKAGE_BYTES, 'PROFILE_NOT_FOUND');
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) fail('PROFILE_NOT_FOUND');
    return { root, manifest };
  }
  async function loadProfile(profileId, { allowCurrent = false } = {}) {
    identifier(profileId, 'profile'); try {
      const root = await realDirectory(profilesRoot), candidate = path.join(root, profileId);
      const candidateInfo = await fs.lstat(candidate); if (candidateInfo.isSymbolicLink() || !candidateInfo.isDirectory()) fail('PROFILE_NOT_FOUND');
      const directory = await fs.realpath(candidate); if (!contained(root, directory)) fail('PROFILE_NOT_FOUND');
      const { root: profileDir, manifest } = await readPackage(directory); if (!contained(root, profileDir)) fail('PROFILE_NOT_FOUND');
      if (!allowCurrent && (profileId === profileContext.name || profileDir === await realDirectory(currentDirectory))) fail('CURRENT_PROFILE_USE_LOCAL');
      return { id: profileId, dir: profileDir, manifest, ...candidates(manifest) };
    } catch (error) { if (error?.code === 'CURRENT_PROFILE_USE_LOCAL') throw error; throw safe(error, 'PROFILE_NOT_FOUND'); }
  }
  async function verifyTui(profile) {
    try {
      const adapter = tuiAdapter(profile.tuiFlavor);
      if (!adapter) fail(profile.tuiConflict ? 'TUI_PROFILE_CONFLICT' : 'TUI_NOT_INSTALLED');
      if (adapter.packageName === null) return;
      const manifest = await readJson(await fs.realpath(path.join(profile.dir, 'node_modules', ...adapter.packageName.split('/'), 'package.json')), MAX_PACKAGE_BYTES, 'TUI_NOT_INSTALLED');
      if (manifest?.name !== adapter.packageName || manifest?.version !== (adapter.flavor === 'dsh-tui' ? expectedTuiVersion : expectedPiTuiVersion)) fail('TUI_NOT_INSTALLED');
    } catch (error) { throw safe(error, 'TUI_NOT_INSTALLED'); }
  }
  // The CLI version is recorded for the Host row; it is no longer a startup
  // gate, because the profile-based CLI may legitimately differ from the
  // version this plugin was authored against.
  async function probeVersion() {
    if (versionPromise) return versionPromise;
    versionController = new AbortController(); const signal = versionController.signal;
    versionPromise = (async () => {
      let timer; try {
        timer = timers.setTimeout(() => versionController?.abort(), startupTimeoutMs); timer.unref?.();
        const executable = await subprocess.resolveExecutable(cliCommand, undefined, signal); let version = null;
        try {
          const handle = subprocess.spawn({ argv: [executable, '--version'], cwd: await verifiedCwd(), stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' }, graceMs, env: { DSH_HOME: profilesHome }, signal });
          try {
            const [stdout, outcome] = await Promise.all([collectText(handle.stdout, MAX_VERSION_BYTES, 'CLI_VERSION_CHECK_FAILED'), handle.done, ignoreStream(handle.stderr)]);
            const first = String(stdout ?? '').trim().split(/\r?\n/u)[0]?.trim() ?? '';
            if (outcome?.exitCode === 0 && CLI_VERSION_OUTPUT.test(first)) version = first;
          } catch (error) {
            log.debug('local runtime version probe command failed', {
              event: 'runtime.version-probe.failed', profileId, error,
            });
            try { handle.terminate(); } catch { /* already gone */ }
            await Promise.resolve(handle.waitForExit?.()).catch(() => false);
          }
        } catch (error) {
            // A failed version probe only hides the version; spawning the Host
            // reports its own error if the executable cannot run at all.
          log.debug('local runtime version probe could not start', {
            event: 'runtime.version-probe.start.failed', profileId, error,
          });
          version = null;
        }
        return { executable, version };
      } finally { timers.clearTimeout(timer); }
    })(); versionPromise.catch(() => { versionPromise = null; }); return versionPromise;
  }
  async function waitForVersion(signal) {
    let cancel; const aborted = new Promise((resolve, reject) => { cancel = reject; });
    const onAbort = () => cancel(failure('OPERATION_CANCELLED')); signal?.addEventListener('abort', onAbort, { once: true });
    try { throwIfAborted(signal); return await Promise.race([probeVersion(), aborted]); } finally { signal?.removeEventListener('abort', onAbort); }
  }
  async function currentVersion() {
    if (typeof currentDshVersion === 'string') return currentDshVersion || null;
    if (typeof currentDshVersion !== 'function') return null;
    const nowMs = Date.now();
    if (currentVersionCache.at && nowMs - currentVersionCache.at < 60_000) return currentVersionCache.value;
    let value = null; try { const result = await currentDshVersion(); if (typeof result === 'string' && result) value = result; } catch (error) {
      log.warn('failed to read current DSH version', { event: 'runtime.current-version.failed', error });
      value = null;
    }
    return (currentVersionCache = { at: nowMs, value }).value;
  }
  // Version and alignment probes are Host-side and cached; `catalog` only
  // reads them and triggers one refresh when the cache is empty or stale.
  function checkEntry(profileId, version) {
    if (!upgrades) return null;
    const key = `${profileId}\u0000${version ?? ''}`, cached = checks.get(key), nowMs = Date.now();
    if (cached && (cached.checking || nowMs - cached.at < versionCheckTtlMs)) return cached;
    const entry = { at: nowMs, checking: true, latestDshVersion: cached?.latestDshVersion ?? null, alignPending: cached?.alignPending ?? null, dshUpgradeAllowed: cached?.dshUpgradeAllowed !== false };
    checks.set(key, entry); (async () => {
      try {
        const result = await upgrades.check({ profileId, dshVersion: version });
        entry.latestDshVersion = typeof result?.latestDshVersion === 'string' ? result.latestDshVersion : null;
        entry.alignPending = typeof result?.alignPending === 'boolean' ? result.alignPending : null; entry.dshUpgradeAllowed = result?.dshUpgradeAllowed !== false;
      } catch (error) {
        log.warn('local runtime upgrade check failed', {
          event: 'runtime.upgrade-check.failed', profileId, error,
        });
      } finally { entry.at = Date.now(); entry.checking = false; }
    })(); return entry;
  }
  function upgradeFields(profileId, version, runtimeId, { probe = true } = {}) {
    const entry = upgrades && probe ? checkEntry(profileId, version) : null;
    const upgrade = upgrades ? upgrades.state({ profileId, runtimeId: runtimeId ?? null }) : null; const noRuntime = runtimeId === null || runtimeId === undefined;
    if (upgrade?.phase === 'done' && noRuntime) {
      // The current Host keeps running the code it booted with; other profiles
      // are not running yet, so a fresh CLI probe is enough to clear the row.
      if (profileId === profileContext.name) suppressedUpgrades.add(profileId); else versionPromise = null;
    }
    if (upgrade?.phase === 'done' || upgrade?.phase === 'failed') for (const key of [...checks.keys()]) if (key.startsWith(`${profileId}\u0000`)) checks.delete(key);
    const known = typeof version === 'string' && version !== '', checking = entry?.checking === true;
    const newer = known && entry?.dshUpgradeAllowed !== false && isNewerVersion(entry?.latestDshVersion, version), alignPending = profileId === 'web' && entry?.alignPending === true;
    const upgradeAvailable = Boolean(upgrades) && known && !checking && upgrade?.phase !== 'running' && !(noRuntime && suppressedUpgrades.has(profileId)) && (newer || alignPending);
    return {
      dshVersion: known ? version : null, latestDshVersion: typeof entry?.latestDshVersion === 'string' ? entry.latestDshVersion : null, checking,
      ...(profileId === 'web' ? { alignPending: typeof entry?.alignPending === 'boolean' ? entry.alignPending : null } : {}), upgradeAvailable, ...(upgrade ? { upgrade } : {}),
    };
  }
  function runtimeById(runtimeId, ownerId, { active = false, kind } = {}) {
    // Discovered Hosts are addressed by their card, never by this service's
    // owned records; they can be attached but not stopped or upgraded.
    if (typeof runtimeId === 'string' && runtimeId.startsWith(DISCOVERED_PREFIX)) fail('RUNTIME_NOT_FOUND');
    identifier(runtimeId, 'runtime'); identifier(ownerId, 'owner'); const record = records.get(runtimeId);
    if (!record) fail('RUNTIME_NOT_FOUND'); if (record.ownerId !== ownerId) fail('RUNTIME_OWNER_MISMATCH');
    if (kind && record.kind !== kind) fail('RUNTIME_NOT_FOUND'); if (active && record.phase !== 'running') fail('RUNTIME_NOT_ACTIVE');
    return record;
  }
  function pruneRecords() {
    for (const [id, record] of records) { if (records.size <= MAX_RETAINED_RUNTIMES) break; if (!ACTIVE_PHASES.has(record.phase)) records.delete(id); }
  }
  function sleep(ms, signal) {
    return new Promise((resolve) => {
      if (signal?.aborted) return resolve();
      let timer; const wake = () => { signal?.removeEventListener('abort', wake); timers.clearTimeout(timer); resolve(); };
      timer = timers.setTimeout(wake, ms); timer.unref?.(); signal?.addEventListener('abort', wake, { once: true });
    });
  }
  function portOf(url) { try { const port = Number(new URL(url).port); return Number.isInteger(port) && port > 0 ? port : null; } catch { return null; } }
  const settleExit = (record, outcome) => { if (outcome !== undefined) record.exit = publicExit(outcome); record.phase = 'exited'; notify(record); pruneRecords(); };
  function adoptCard(record, card) {
    let url; try { url = validateWebUrl(card.url); } catch { return false; }
    // The replacement is not this process's child: there is no handle to
    // signal, so ending the record must never pretend to stop it.
    Object.assign(record, { pid: Number.isInteger(card.pid) ? card.pid : record.pid, port: Number.isInteger(card.port) ? card.port : portOf(url), url, phase: 'running', exit: undefined, adopted: true, handle: null });
    notify(record); return true;
  }
  // An adopted Host has no child handle, so its exits are invisible to us. Its
  // card is the only source of truth for "is it still there, and on which
  // port": re-read it before answering, otherwise a second restart would leave
  // the Shell pointing at a URL that no longer exists.
  async function refreshAdopted(record) {
    if (record?.adopted !== true || !ACTIVE_PHASES.has(record.phase)) return;
    const hosts = await safeCards(), card = hosts && findCard(hosts, record);
    if (card) adoptCard(record, card);
  }
  // The Host exited without being asked to. A Guest Host restarts itself and
  // republishes its card under the same host key; wait for that card before
  // settling on `exited`. The wait is abortable by stop and dispose.
  function restart(record) {
    const controller = new AbortController(); record.restartController = controller;
    const stopped = () => controller.signal.aborted || disposed; const task = (async () => {
      const deadline = Date.now() + restartWaitMs; try {
        for (;;) {
          if (stopped()) return; const card = await listCards().then((listed) => findCard(hostsOf(listed), record, true)).catch(() => null);
          if (stopped()) return; if (card && adoptCard(record, card)) return;
          const remaining = deadline - Date.now();
          if (remaining <= 0) break;
          await sleep(Math.min(restartPollMs, remaining), controller.signal);
        }
      } catch (error) {
        log.warn('local runtime restart wait discovery failed', {
          event: 'runtime.restart-discovery.failed', runtimeId: record.id, profileId: record.profileId, error,
        });
        // A discovery failure ends the wait; it must never surface as a crash.
      }
      if (stopped()) return;
      settleExit(record);
    })(); record.restartTask = task.catch((error) => {
      log.warn('local runtime restart wait rejected', {
        event: 'runtime.restart.failed', runtimeId: record.id, profileId: record.profileId, error,
      });
      return null;
    });
    // Announce only after the task is observable, so a listener that reacts to
    // `restarting` can already wait on it.
    record.phase = 'restarting'; notify(record); return record.restartTask;
  }
  function watch(record) {
    const finish = async (outcome) => {
      record.doneObserved = true; record.exit = publicExit(outcome);
      if (record.kind === 'tui') await record.outputTask?.catch(() => null);
      // A running Web Host that disappears on its own may be restarting
      // itself; only an explicit stop is final.
      if (record.kind === 'web' && record.phase === 'running' && !disposed) { await restart(record); return; }
      if (record.phase !== 'stopping' || record.exitCheckObserved) record.phase = 'exited'; notify(record); pruneRecords();
    }; void record.handle.done.then(finish, (error) => {
      log.warn('local runtime exit wait rejected', {
        event: 'runtime.exit-wait.failed', runtimeId: record.id, profileId: record.profileId, error,
      });
      finish(null);
    }).catch((error) => {
      log.warn('local runtime exit handler failed', {
        event: 'runtime.exit-handler.failed', runtimeId: record.id, profileId: record.profileId, error,
      });
    });
  }
  async function terminateHandle(record) {
    if (!record.handle) return;
    record.termination ??= (async () => {
      if (record.kind === 'web') {
        record.handle.terminate(); let failed = false, exitError;
        try { failed = (await record.handle.waitForExit()) === false; if (failed) exitError = failure('RUNTIME_STOP_FAILED'); }
        catch (error) { failed = true; exitError = error; }
        record.exitCheckObserved = true;
        if (failed) { if (record.doneObserved) settleExit(record); throw exitError; }
      } else await record.handle.terminate(); const outcome = await record.handle.done.catch(() => null);
      if (record.kind === 'tui') await record.outputTask?.catch(() => null);
      settleExit(record, outcome);
    })(); return record.termination;
  }
  async function stopRecord(record) {
    if (record.stopPromise) return record.stopPromise;
    // An adopted Host is not this process's child, and a restart wait has no
    // process left to signal: both only end the Shell record.
    const detachable = record.phase === 'restarting' || record.adopted === true; record.phase = 'stopping'; record.restartController?.abort(); notify(record);
    record.stopPromise = (async () => {
      record.startController?.abort(); await record.startPromise?.catch(() => null); await record.restartTask?.catch(() => null);
      if (detachable) { record.handle = null; record.phase = 'exited'; }
      else { await terminateHandle(record); if (!record.handle) record.phase = 'exited'; }
      notify(record); pruneRecords();
    })(); return record.stopPromise;
  }
  function webUrl(record, signal) {
    let resolveReady, rejectReady, settled = false; const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
    const finish = (error, url) => { if (settled) return; settled = true; signal?.removeEventListener('abort', onAbort); if (error) rejectReady(error); else resolveReady(url); };
    const onAbort = () => finish(failure('OPERATION_CANCELLED')); signal?.addEventListener('abort', onAbort, { once: true }); if (signal?.aborted) onAbort();
    const drain = (async () => {
      const decoder = new StringDecoder('utf8'); let pending = '';
      try {
        for await (const chunk of record.handle.stdout) {
          const decoded = decoder.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          if (settled) { pending = ''; continue; }
          const lines = (pending + decoded).split(/\r?\n/u); pending = lines.pop() ?? '';
          for (const line of lines) {
            if (Buffer.byteLength(line, 'utf8') > MAX_WEB_LINE_BYTES) throw failure('WEB_STARTUP_FAILED');
            const match = /^dsh web: (\S+)$/u.exec(line);
            if (match) { finish(null, validateWebUrl(match[1])); pending = ''; break; }
          }
          if (!settled && Buffer.byteLength(pending, 'utf8') > MAX_WEB_LINE_BYTES) throw failure('WEB_STARTUP_FAILED');
          throwIfAborted(signal);
        }
        if (!settled) finish(failure('WEB_STARTUP_FAILED'));
      } catch (error) { finish(safe(error, 'WEB_STARTUP_FAILED')); }
    })(); return { ready, drain };
  }
  // A profile that installs the guest package already loads its own bridge; the
  // boot patch is only the fallback for profiles that do not.
  async function profileHasGuest(profileId) {
    try {
      const profile = await loadProfile(profileId, { allowCurrent: true }), bundles = profile.manifest?.dsh?.profile?.bundles;
      return Array.isArray(bundles) && bundles.includes('dsh-workspace-guest');
    } catch (error) {
      log.debug('local runtime profile guest check failed', {
        event: 'runtime.profile-guest-check.failed', profileId, error,
      });
      return false;
    }
  }
  async function startHostProcess(record, executable, extra, signal) {
    if (record.kind === 'web') {
      const guestPatch = WEB_CWD_PATCH && !await profileHasGuest(record.profileId) ? ['--patch', WEB_CWD_PATCH] : [];
      record.handle = subprocess.spawn({ argv: [executable, '--profile', record.profileId, ...guestPatch, '--no-open', '--host', '127.0.0.1', '--port', '0'], cwd: await verifiedCwd(), stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' }, graceMs, env: webEnvironment(profilesHome, record.id), signal });
      watch(record); void ignoreStream(record.handle.stderr); const output = webUrl(record, signal);
      record.outputTask = output.drain; record.url = await output.ready; record.port = portOf(record.url);
      if (Number.isInteger(record.handle?.pid)) record.pid = record.handle.pid;
      return { runtimeId: record.id, url: record.url };
    }
    const actualCwd = await realDirectory(extra.cwd); let argv = [executable, '--profile', record.profileId];
    if (extra.command !== undefined) {
      const parsed = parseCommandLine(extra.command); argv = [await subprocess.resolveExecutable(parsed[0], undefined, signal), ...parsed.slice(1)];
    }
    record.handle = await subprocess.spawnTerminal({ argv, cwd: actualCwd, env: tuiEnvironment(record.tuiFlavor, { home: profilesHome, cwd: actualCwd }), cols: record.cols, rows: record.rows, terminalType: 'xterm-256color', graceMs, signal });
    record.outputTask = consumeTerminal(record, record.handle.output); watch(record); return { runtimeId: record.id };
  }
  function waitForWeb(record, callerSignal) {
    const waiter = {}; record.waiters.add(waiter);
    return new Promise((resolve, reject) => {
      let settled = false; const finish = (callback) => {
        if (settled) return;
        settled = true; record.waiters.delete(waiter); callerSignal?.removeEventListener('abort', cancel); callback();
      }; const cancel = () => {
        finish(() => reject(failure('OPERATION_CANCELLED')));
        if (record.phase === 'starting' && record.waiters.size === 0) record.startController?.abort();
      };
      // A Host that restarted itself answers with the replacement's URL, not
      // the URL captured when the Shell spawned the dead process.
      const settle = (value) => {
        if (record.kind === 'web' && record.phase === 'exited') { finish(() => reject(failure('RUNTIME_NOT_ACTIVE'))); return; }
        if (record.kind === 'web' && record.phase === 'running' && typeof record.url === 'string') { finish(() => resolve({ runtimeId: record.id, url: record.url })); return; }
        finish(() => resolve(value));
      }; record.startPromise.then((value) => {
        const pending = record.phase === 'restarting' ? record.restartTask : null;
        if (pending) pending.catch(() => null).then(() => settle(value)); else settle(value);
      }, (error) => finish(() => reject(error)));
      if (callerSignal?.aborted) cancel(); else callerSignal?.addEventListener('abort', cancel, { once: true });
    });
  }
  function start(kind, profileId, ownerId, extra) {
    if (disposed) fail('SERVICE_DISPOSED'); identifier(profileId, 'profile'); identifier(ownerId, 'owner');
    if (profileId === profileContext.name) fail('CURRENT_PROFILE_USE_LOCAL');
    const existing = [...records.values()].find((record) => record.profileId === profileId && ACTIVE_PHASES.has(record.phase));
    if (existing && kind === 'web' && existing.kind === 'web') {
      if (existing.phase === 'stopping' || existing.startController?.signal.aborted) fail('RUNTIME_NOT_ACTIVE');
      if (existing.ownerId !== ownerId) fail('PROFILE_HOST_CONFLICT');
      return waitForWeb(existing, extra.signal);
    }
    if (existing && (kind === 'web' || existing.kind !== 'tui')) fail('PROFILE_HOST_CONFLICT');
    if (extra.confirmIndependentHost !== true) fail('INDEPENDENT_HOST_CONFIRMATION_REQUIRED');
    if ([...records.values()].filter((record) => ACTIVE_PHASES.has(record.phase)).length >= MAX_ACTIVE_RUNTIMES) fail('RUNTIME_LIMIT_REACHED');
    const id = makeId(); if (records.has(id)) fail('RUNTIME_ID_CONFLICT');
    const record = {
      id, kind, tuiFlavor: null, profileId, ownerId, dshVersion: null, phase: 'starting', owned: true, handle: null, startPromise: null, stopPromise: null, termination: null,
      startController: new AbortController(), url: null, pid: null, port: null, adopted: false, restartController: null, restartTask: null, exit: undefined,
      doneObserved: false, exitCheckObserved: false, waiters: new Set(), listeners: new Set(), chunks: [], bytes: 0, firstSeq: 0, nextSeq: 0, truncatedFirstSeq: null,
      maxBytes: terminalBytes, cols: extra.cols, rows: extra.rows,
    }; records.set(record.id, record);
    const signal = record.startController.signal; let timer, timedOut = false;
    const callerSignal = kind === 'web' ? undefined : extra.signal, cancel = () => record.startController?.abort();
    callerSignal?.addEventListener('abort', cancel, { once: true }); record.startPromise = (async () => {
      try {
        timer = timers.setTimeout(() => { timedOut = true; record.startController?.abort(); }, startupTimeoutMs); timer.unref?.(); throwIfAborted(callerSignal);
        const [profile, probe] = await Promise.all([loadProfile(profileId), waitForVersion(signal)]); throwIfAborted(signal);
        record.dshVersion = probe.version ?? null;
        if (kind === 'web' && !profile.web) fail('PROFILE_NOT_FOUND');
        if (kind === 'tui' && profile.tuiConflict) fail('TUI_PROFILE_CONFLICT');
        if (kind === 'tui' && !profile.tui) fail('TUI_NOT_INSTALLED');
        if (kind === 'tui') { record.tuiFlavor = profile.tuiFlavor; await verifyTui(profile); }
        throwIfAborted(signal); const result = await startHostProcess(record, probe.executable, extra, signal);
        throwIfAborted(signal);
        if (record.phase === 'starting' && !record.doneObserved) record.phase = 'running';
        notify(record);
        log.info('local runtime started', {
          event: 'runtime.started', runtimeId: record.id, kind: record.kind, profileId: record.profileId,
          dshVersion: record.dshVersion, pid: record.pid ?? null, port: record.port ?? null,
        });
        return result;
      } catch (error) {
        log.error('local runtime failed to start', {
          event: 'runtime.start.failed', runtimeId: record.id, kind: record.kind, profileId: record.profileId,
          ownerId: record.ownerId, timedOut, error,
        });
        record.phase = kind === 'web' && record.handle ? 'stopping' : 'failed'; notify(record); await terminateHandle(record).catch(() => null);
        if (timedOut) fail('STARTUP_TIMEOUT'); throw safe(error, kind === 'web' ? 'WEB_STARTUP_FAILED' : 'INVALID_INPUT');
      } finally { timers.clearTimeout(timer); callerSignal?.removeEventListener('abort', cancel); record.startController = null; }
    })(); return kind === 'web' ? waitForWeb(record, extra.signal) : record.startPromise;
  }
  /** Lists the readable profiles under `<home>/profiles`, sorted by id. */
  async function catalogProfiles() {
    const profiles = [], warnings = []; let entries; try { entries = await fs.readdir(await realDirectory(profilesRoot), { withFileTypes: true }); }
    catch (error) { if (error?.code === 'ENOENT') return { profiles, warnings, missing: true }; throw safe(error, 'PROFILE_NOT_FOUND'); }
    for (const entry of entries.slice(0, 256)) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      try { const profile = await loadProfile(entry.name, { allowCurrent: true }); profiles.push({ id: profile.id, isCurrent: profile.dir === await realDirectory(currentDirectory), web: profile.web, tui: profile.tui, tuiFlavor: profile.tuiFlavor }); }
      catch { warnings.push({ code: 'PROFILE_CANDIDATE_INVALID', message: ERRORS.PROFILE_CANDIDATE_INVALID }); }
    }
    profiles.sort((left, right) => left.id.localeCompare(right.id)); return { profiles, warnings, missing: false };
  }
  async function catalog({ ownerId } = {}) {
    if (ownerId !== undefined) identifier(ownerId, 'owner');
    const listed = await catalogProfiles(), { profiles, warnings } = listed;
    for (const record of records.values()) await refreshAdopted(record);
    const discovered = await discoveredRows(), base = { currentProfile: profileContext.name, defaultCwd: profileContext.cwd };
    if (listed.missing) return { ...base, profiles: [], currentHost: null, runtimes: [...publicRuntimes(ownerId), ...discovered], warnings };
    const current = profiles.find((profile) => profile.isCurrent) ?? null;
    const currentHost = current?.web ? { current: true, profileId: current.id, ...upgradeFields(current.id, await currentVersion(), null) } : null; const stopped = await stoppedProfileRows(profiles);
    return { ...base, profiles, currentHost, runtimes: [...publicRuntimes(ownerId), ...stopped, ...discovered], warnings };
  }
  // Valid local cards that no active record owns. They can be attached and
  // opened, never stopped or upgraded, and their authenticated URL stays
  // private until `attachDiscovered`.
  async function discoveredRows() {
    const hosts = await safeCards(); if (!hosts) return [];
    const active = new Set([...records.values()].filter((record) => ACTIVE_PHASES.has(record.phase)).map((record) => record.id)); return hosts.filter((host) => {
      if (!host || typeof host.instanceId !== 'string' || typeof host.profileId !== 'string') return false;
      // The Desktop profile is never a Guest Web Host. A card there can only
      // come from an older build that mounted the Guest by mistake; it must not
      // turn into a manageable row.
      if (host.profileId === 'desktop') return false;
      return !active.has(host.hostKey);
    })
      .map((host) => ({ id: `${DISCOVERED_PREFIX}${host.instanceId}`, kind: 'web', profileId: host.profileId, source: 'discovered', phase: 'running', owned: false, canStop: false, attachable: true }));
  }
  /**
   * Web profiles that are not running still own an upgrade slot: the launcher
   * shows them as stopped rows so a pending desktop alignment is visible
   * without starting the old plugin set first.
   */
  async function stoppedProfileRows(profiles) {
    if (!upgrades) return []; const active = new Set([...records.values()].filter((record) => record.kind === 'web' && ACTIVE_PHASES.has(record.phase)).map((record) => record.profileId));
    const ids = profiles.filter((profile) => profile.web && !profile.isCurrent && !active.has(profile.id) && profile.id !== 'desktop' && profile.id !== 'headless').map((profile) => profile.id);
    if (!ids.length) return [];
    const probe = await probeVersion().catch(() => null), version = typeof probe?.version === 'string' ? probe.version : null;
    return ids.map((profileId) => ({ id: `profile:${profileId}`, kind: 'web', profileId, source: 'local', phase: 'stopped', owned: true, canStop: false, ...upgradeFields(profileId, version, null) }));
  }
  function publicRuntimes(ownerId) {
    return [...records.values()].map((record) => {
      const base = {
        id: record.id, kind: record.kind, profileId: record.profileId, source: 'local', phase: record.phase, owned: true,
        // An adopted Host is not this process's child: ending the record would
        // forget a live Host rather than stop it.
        ...ownerId !== undefined ? { canStop: record.ownerId === ownerId && record.adopted !== true && ACTIVE_PHASES.has(record.phase) } : {},
        ...record.exit ? { exit: record.exit } : {},
      };
      if (record.kind !== 'web') return { ...base, dshVersion: typeof record.dshVersion === 'string' ? record.dshVersion : null };
      return { ...base, ...upgradeFields(record.profileId, record.dshVersion, record.id, { probe: ACTIVE_PHASES.has(record.phase) }) };
    });
  }
  async function openWebAligned({ profileId, ownerId, confirmIndependentHost, signal, onProgress } = {}) {
    if (disposed) fail('SERVICE_DISPOSED'); identifier(profileId, 'profile'); identifier(ownerId, 'owner');
    if (profileId === profileContext.name) fail('CURRENT_PROFILE_USE_LOCAL');
    if (signal?.aborted) fail('OPERATION_CANCELLED');
    const report = typeof onProgress === 'function' ? onProgress : null;
    const existing = [...records.values()].find((record) => record.profileId === profileId && ACTIVE_PHASES.has(record.phase));
    if (existing && existing.kind !== 'web') fail('PROFILE_HOST_CONFLICT');
    if (existing) {
      if (existing.phase === 'stopping' || existing.startController?.signal.aborted) fail('RUNTIME_NOT_ACTIVE');
      if (existing.ownerId !== ownerId) fail('PROFILE_HOST_CONFLICT');
    }
    if (!existing && confirmIndependentHost !== true) fail('INDEPENDENT_HOST_CONFIRMATION_REQUIRED');
    if (!existing && [...records.values()].filter((record) => ACTIVE_PHASES.has(record.phase)).length >= MAX_ACTIVE_RUNTIMES) fail('RUNTIME_LIMIT_REACHED');
    report?.({ phase: 'checking' });
    const profile = await loadProfile(profileId);
    if (!profile.web) fail('PROFILE_NOT_FOUND');
    throwIfAborted(signal);
    let observed = typeof existing?.dshVersion === 'string' ? existing.dshVersion : null;
    if (!observed) { const probe = await probeVersion().catch(() => null); observed = typeof probe?.version === 'string' ? probe.version : null; }
    const targetDsh = await currentVersion();
    let result = { changed: false, changedDsh: false, changedGuest: false, dshVersion: targetDsh ?? observed, guestVersion: null };
    if (typeof upgrades?.alignForOpen === 'function') {
      try {
        result = await upgrades.alignForOpen({ profileId, currentDshVersion: observed, localDshVersion: targetDsh, onProgress: report });
      } catch (error) {
        versionPromise = null;
        log.error('local runtime open alignment failed', {
          event: 'runtime.open.align.failed', profileId, ownerId, error,
        });
        throw safe(error, 'UPGRADE_INSTALL_FAILED');
      }
      versionPromise = null;
    }
    throwIfAborted(signal);
    const dshVersion = result.dshVersion ?? targetDsh ?? observed, guestVersion = result.guestVersion ?? null;
    let restartNeeded = result.changedDsh === true || result.changedGuest === true;
    if (existing) {
      const cards = await safeCards(), card = cards?.find((host) => host.hostKey === existing.id);
      const runningGuest = typeof card?.guestVersion === 'string' ? card.guestVersion : null;
      if (targetDsh && typeof existing.dshVersion === 'string' && existing.dshVersion && existing.dshVersion !== targetDsh) restartNeeded = true;
      if (guestVersion && runningGuest && runningGuest !== guestVersion) restartNeeded = true;
      if (!restartNeeded) {
        report?.({ phase: 'opening', ...(dshVersion ? { version: dshVersion } : {}), ...(guestVersion ? { guestVersion } : {}) });
        return waitForWeb(existing, signal);
      }
      report?.({ phase: 'restarting', ...(dshVersion ? { version: dshVersion, toVersion: dshVersion } : {}), ...(guestVersion ? { guestVersion } : {}) });
      await stopRecord(existing);
      throwIfAborted(signal);
    }
    report?.({ phase: 'starting', ...(dshVersion ? { version: dshVersion } : {}), ...(guestVersion ? { guestVersion } : {}) });
    const opened = await start('web', profileId, ownerId, { confirmIndependentHost: true, signal });
    report?.({ phase: 'opening', ...(dshVersion ? { version: dshVersion } : {}), ...(guestVersion ? { guestVersion } : {}) });
    return opened;
  }
  return {
    catalog,
    openWeb(input = {}) {
      const { profileId, ownerId, confirmIndependentHost, signal } = input;
      if (typeof upgrades?.alignForOpen === 'function') return openWebAligned(input);
      return start('web', profileId, ownerId, { confirmIndependentHost, signal });
    },
    async attachWeb({ runtimeId, ownerId } = {}) {
      const record = runtimeById(runtimeId, ownerId, { active: true, kind: 'web' }); await refreshAdopted(record);
      if (typeof record.url !== 'string') fail('RUNTIME_NOT_ACTIVE');
      return { runtimeId: record.id, url: record.url };
    },
    async attachDiscovered({ instanceId, ownerId } = {}) {
      if (typeof instanceId !== 'string' || !/^[a-f0-9]{32}$/u.test(instanceId)) fail('INVALID_INPUT');
      identifier(ownerId, 'owner'); const host = ((await safeCards()) ?? []).find((item) => item?.instanceId === instanceId && typeof item.url === 'string');
      if (!host) fail('RUNTIME_NOT_FOUND');
      return { runtimeId: `${DISCOVERED_PREFIX}${host.instanceId}`, url: host.url };
    },
    openTui({ profileId, ownerId, cwd, cols, rows, confirmIndependentHost, command, signal } = {}) {
      const size = dimensions(cols, rows); absolute(cwd); return start('tui', profileId, ownerId, { ...size, cwd, confirmIndependentHost, command, signal });
    },
    async readTerminal({ runtimeId, ownerId, afterSeq = 0 } = {}) {
      if (!Number.isSafeInteger(afterSeq) || afterSeq < -1) fail('INVALID_INPUT');
      const record = runtimeById(runtimeId, ownerId, { kind: 'tui' });
      const chunks = record.chunks.filter((chunk) => chunk.seq > afterSeq).map(({ seq, data }) => ({ seq, data }));
      const loss = afterSeq < record.firstSeq - 1 || (record.truncatedFirstSeq !== null && afterSeq < record.truncatedFirstSeq);
      return { chunks, nextSeq: record.nextSeq, firstSeq: record.firstSeq, loss, phase: record.phase, ...record.exit ? { exit: record.exit } : {} };
    },
    subscribeTerminal({ runtimeId, ownerId }, listener) {
      if (typeof listener !== 'function') fail('INVALID_INPUT');
      const record = runtimeById(runtimeId, ownerId, { kind: 'tui' }); record.listeners.add(listener); return () => { record.listeners.delete(listener); };
    },
    async writeTerminal({ runtimeId, ownerId, data } = {}) {
      if (typeof data !== 'string' || Buffer.byteLength(data, 'utf8') > MAX_TERMINAL_WRITE_BYTES) fail('INVALID_INPUT');
      const record = runtimeById(runtimeId, ownerId, { active: true, kind: 'tui' });
      try { await record.handle.write(data); } catch (error) { throw safe(error, 'INVALID_INPUT'); }
    },
    async resizeTerminal({ runtimeId, ownerId, cols, rows } = {}) {
      const size = dimensions(cols, rows), record = runtimeById(runtimeId, ownerId, { active: true, kind: 'tui' });
      try { await record.handle.resize(size.cols, size.rows); } catch (error) { throw safe(error, 'INVALID_INPUT'); }
    },
    async stop({ runtimeId, ownerId } = {}) {
      try { await stopRecord(runtimeById(runtimeId, ownerId)); } catch (error) {
        log.error('local runtime stop failed', {
          event: 'runtime.stop.failed', runtimeId, ownerId, error,
        });
        throw safe(error, 'RUNTIME_STOP_FAILED');
      }
    },
    async upgrade({ runtimeId, ownerId, profileId } = {}) {
      if (!upgrades) fail('UPGRADE_RUNTIME_UNAVAILABLE');
      if (runtimeId !== undefined && runtimeId !== null) {
        const record = runtimeById(runtimeId, ownerId, { active: true, kind: 'web' }); const version = typeof record.dshVersion === 'string' ? record.dshVersion : null;
        return upgrades.start({ profileId: record.profileId, runtimeId: record.id, dshVersion: version, stopHost: async () => { await stopRecord(record); } });
      }
      identifier(ownerId, 'owner');
      // A stopped Web profile has no Host to stop; the probe supplies the CLI
      // version and the executor's own validation rejects non-Web profiles.
      if (typeof profileId === 'string' && profileId && profileId !== profileContext.name) {
        identifier(profileId, 'profile'); const profile = await loadProfile(profileId); if (!profile.web) fail('PROFILE_NOT_FOUND');
        const probe = await probeVersion().catch(() => null); return upgrades.start({ profileId, runtimeId: null, dshVersion: typeof probe?.version === 'string' ? probe.version : null, stopHost: null });
      }
      return upgrades.start({ profileId: profileContext.name, runtimeId: null, dshVersion: await currentVersion(), stopHost: null });
    },
    dispose() {
      if (disposePromise) return disposePromise;
      disposed = true; disposePromise = (async () => {
        versionController?.abort(); await versionPromise?.catch(() => null);
        const results = await Promise.allSettled([...records.values()].map((record) => stopRecord(record)));
        if (results.some((result) => result.status === 'rejected')) {
          for (const result of results) if (result.status === 'rejected') {
            log.error('local runtime failed to stop during disposal', {
              event: 'runtime.dispose.stop.failed', error: result.reason,
            });
          }
          fail('RUNTIME_STOP_FAILED');
        }
      })(); return disposePromise;
    },
  };
}
