// Desktop-side durable state for automatic sync. Only policy, fingerprints,
// ownership names and safe diagnostics belong here; credential values are
// never accepted by this store.

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

import { getLogger } from '../../logging.js';
import { normalizeWhitelist, defaultWhitelist } from './policy.js';

const log = getLogger('ssh-remote.auto-sync.store');
const MAX_WHITELIST = 512;
const MAX_TARGETS = 128;
const MAX_RECORDS = 512;
const NAME = /^(?:@[A-Za-z0-9][A-Za-z0-9._-]*\/)?[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/u;
const SECRET_FIELD = /^(?:value|secret|token|password|passphrase|apiKey|api_key|cookie)$/iu;

function cleanName(value) { return typeof value === 'string' && NAME.test(value) ? value : null; }
function clone(value) { return structuredClone(value); }

function emptyState() {
  return { version: 1, whitelist: normalizeWhitelist(defaultWhitelist()), targets: {} };
}

function sanitizeDiagnostic(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const out = {};
  for (const [key, value] of Object.entries(entry)) {
    if (SECRET_FIELD.test(key)) continue;
    if (typeof value === 'string') out[key] = value.slice(0, 320);
    else if (typeof value === 'number' || typeof value === 'boolean' || value === null) out[key] = value;
    else if (key === 'fields' || key === 'items' || key === 'skipped') {
      out[key] = Array.isArray(value) ? value.slice(0, MAX_RECORDS).map(sanitizeDiagnostic).filter(Boolean) : [];
    }
  }
  return out;
}

function validateState(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.version !== 1) return emptyState();
  const whitelist = normalizeWhitelist(Array.isArray(raw.whitelist) ? raw.whitelist.filter(cleanName) : defaultWhitelist())
    .slice(0, MAX_WHITELIST);
  const targets = {};
  for (const [key, target] of Object.entries(raw.targets && typeof raw.targets === 'object' ? raw.targets : {}).slice(0, MAX_TARGETS)) {
    if (!target || typeof target !== 'object' || Array.isArray(target)) continue;
    const safe = {
      hostId: typeof target.hostId === 'string' ? target.hostId : key,
      profileId: cleanName(target.profileId) ?? 'web',
      status: ['synced', 'pending', 'syncing', 'attention', 'error'].includes(target.status) ? target.status : 'pending',
      fingerprint: typeof target.fingerprint === 'string' ? target.fingerprint.slice(0, 128) : null,
      lastSyncAt: typeof target.lastSyncAt === 'string' ? target.lastSyncAt : null,
      lastError: typeof target.lastError === 'string' ? target.lastError.slice(0, 128) : null,
      counts: target.counts && typeof target.counts === 'object' ? {
        plugins: Number(target.counts.plugins) || 0,
        config: Number(target.counts.config) || 0,
        preferences: Number(target.counts.preferences) || 0,
      } : { plugins: 0, config: 0, preferences: 0 },
      autoIncompatible: {},
      knownPlugins: Array.isArray(target.knownPlugins) ? target.knownPlugins.filter(cleanName).slice(0, MAX_RECORDS) : [],
      managedCredentials: Array.isArray(target.managedCredentials) ? target.managedCredentials.filter(cleanName).slice(0, MAX_RECORDS) : [],
      credentialFingerprints: target.credentialFingerprints && typeof target.credentialFingerprints === 'object' ? Object.fromEntries(Object.entries(target.credentialFingerprints).filter(([k, v]) => NAME.test(k) && typeof v === 'string' && /^[a-f0-9]{64}$/u.test(v)).slice(0, MAX_RECORDS)) : {},
      credentialOwners: target.credentialOwners && typeof target.credentialOwners === 'object' ? Object.fromEntries(Object.entries(target.credentialOwners).filter(([k, v]) => NAME.test(k) && cleanName(v)).slice(0, MAX_RECORDS)) : {},
      rejectedConfig: Array.isArray(target.rejectedConfig) ? target.rejectedConfig.filter((item) => item && cleanName(item.id)).map((item) => ({ id: item.id, hash: typeof item.hash === 'string' ? item.hash : '', reason: String(item.reason ?? '').slice(0, 160) })).slice(0, MAX_RECORDS) : [],
      rejectedPreferences: Array.isArray(target.rejectedPreferences) ? target.rejectedPreferences.filter((item) => item && typeof item.path === 'string').map((item) => ({ path: item.path, hash: typeof item.hash === 'string' ? item.hash : '', reason: String(item.reason ?? '').slice(0, 160) })).slice(0, MAX_RECORDS) : [],
      attention: Array.isArray(target.attention) ? target.attention.map(sanitizeDiagnostic).filter(Boolean).slice(0, MAX_RECORDS) : [],
      autoExcluded: Array.isArray(target.autoExcluded) ? target.autoExcluded.map(sanitizeDiagnostic).filter(Boolean).slice(0, MAX_RECORDS) : [],
      needsLogin: Array.isArray(target.needsLogin) ? target.needsLogin.filter(cleanName).slice(0, MAX_RECORDS) : [],
      instances: target.instances && typeof target.instances === 'object' ? Object.fromEntries(Object.entries(target.instances).filter(([, v]) => cleanName(v)).slice(0, MAX_RECORDS)) : {},
      lastSeenAt: typeof target.lastSeenAt === 'string' ? target.lastSeenAt : null,
    };
    for (const [name, info] of Object.entries(target.autoIncompatible && typeof target.autoIncompatible === 'object' ? target.autoIncompatible : {}).slice(0, MAX_RECORDS)) {
      if (cleanName(name) && info && typeof info === 'object' && typeof info.version === 'string') {
        safe.autoIncompatible[name] = { version: info.version.slice(0, 256), reason: String(info.reason ?? '').slice(0, 160) };
      }
    }
    targets[key] = safe;
  }
  return { version: 1, whitelist, targets };
}

export class AutoSyncStore {
  constructor({ file, fsImpl = fs } = {}) {
    if (typeof file !== 'string' || !path.isAbsolute(file)) throw new TypeError('AutoSyncStore needs an absolute file path.');
    this.file = file;
    this.fs = fsImpl;
    this.state = null;
    this.queue = Promise.resolve();
  }

  async load() {
    if (this.state) return this.snapshot();
    try {
      this.state = validateState(JSON.parse(await this.fs.readFile(this.file, 'utf8')));
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        log.error('auto-sync state file is unreadable; resetting state', {
          event: 'auto-sync.store.load.failed', file: this.file, error,
        });
        // A damaged file must not kill sync; keep a private copy for repair.
        try {
          await this.fs.rename(this.file, `${this.file}.damaged-${Date.now()}`);
        } catch (renameError) {
          log.warn('failed to preserve damaged auto-sync state file', {
            event: 'auto-sync.store.backup.failed', file: this.file, error: renameError,
          });
        }
      } else {
        log.debug('auto-sync state file does not exist; starting with defaults', {
          event: 'auto-sync.store.created', file: this.file,
        });
      }
      this.state = emptyState();
      await this.persist();
    }
    return this.snapshot();
  }

  snapshot() { return clone(this.state ?? emptyState()); }

  async persist() {
    await this.fs.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const temporary = `${this.file}.${process.pid}.${randomUUID()}.tmp`;
    await this.fs.writeFile(temporary, `${JSON.stringify(this.state, null, 2)}\n`, { mode: 0o600 });
    await this.fs.rename(temporary, this.file);
    try {
      await this.fs.chmod(this.file, 0o600);
    } catch (error) {
      log.debug('auto-sync state file mode could not be restricted', {
        event: 'auto-sync.store.chmod.failed', file: this.file, error,
      });
    }
  }

  async update(mutate) {
    if (!this.state) await this.load();
    const run = this.queue.then(async () => {
      const draft = clone(this.state);
      const result = await mutate(draft);
      this.state = validateState(draft);
      await this.persist();
      return result === undefined ? this.snapshot() : result;
    });
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }

  async setWhitelisted(name, enabled) {
    if (!cleanName(name)) throw Object.assign(new Error('Invalid plugin name.'), { code: 'INVALID_REQUEST' });
    return this.update((draft) => {
      const set = new Set(draft.whitelist);
      if (enabled) { if (set.size >= MAX_WHITELIST && !set.has(name)) throw Object.assign(new Error('Whitelist is full.'), { code: 'SYNC_WHITELIST_FULL' }); set.add(name); }
      else set.delete(name);
      draft.whitelist = [...set].sort();
      return draft.whitelist;
    });
  }

  async setTarget(key, value) {
    return this.update((draft) => {
      const current = draft.targets[key] ?? { hostId: value.hostId ?? key.split(':')[0], profileId: value.profileId ?? 'web' };
      draft.targets[key] = validateState({ version: 1, whitelist: [], targets: { [key]: { ...current, ...value } } }).targets[key];
      return draft.targets[key];
    });
  }

  async removeTarget(key) {
    return this.update((draft) => { delete draft.targets[key]; return true; });
  }
}
