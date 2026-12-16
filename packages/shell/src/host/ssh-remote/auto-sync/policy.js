// Pure Desktop -> remote Web projection. No file, process or network access.
// The Desktop is the only desired-state source; this module only decides what
// of that state is portable to a foreign Web profile and what must be skipped.

import { parsePatchEntries } from '../remote-config.js';

export const LOCKED_DESKTOP = Object.freeze(['dsh-workspace-shell']);
// Former standalone package name kept only to filter old clients/state; it is
// an internal part of dsh-workspace-shell now.
export const LEGACY_SSH_MANAGER = '@local/dsh-ssh-remote';
export const LOCKED_TARGET = Object.freeze(['dsh-workspace-guest']);
export const PRESET_DESKTOP_ONLY = Object.freeze(['dsh-codex-cua', 'dsh-pet', '@xmanrui/dsh-im']);
const LOCKED_DESKTOP_SET = new Set(LOCKED_DESKTOP);
const LOCKED_TARGET_SET = new Set(LOCKED_TARGET);
const MACHINE_SPEC = /(?:^|[\s"'=])(?:file|link):|^\.{0,2}\//u;
const OFFICIAL = (name) => typeof name === 'string' && name.startsWith('@deepseek-ai/');
const PROFILE_FILE = /^\.dsh-[A-Za-z0-9._-]+\.json$/u;
const EXCLUDED_FILE = /(?:secret|token|grant|credential|password|running|history|cache|discovery|session|ledger)/iu;
const STATEFUL_FILE = /(?:^|[.-])(?:active|resume|branch|tree|worktree|worktrees|complete|predict|later|installed|board|turkish|untangle|auto-backup|goal|memory|secrets|state)(?:[.-]|$)/iu;
const EXCLUDED_KEY = /(?:secret|token|grant|credential|password|passwd|apikey|api[_-]?key|authorization|cookie|sessionid|deviceid|passphrase)/iu;
const MACHINE_KEY = /(?:^|[_-])(?:path|paths|cwd|workdir|workdirs|workspace|workspaces|directory|dir|root|command|commands|executable|exe|binary|script|file|filename|identityfile|hostkey|hostname|port|pid|sessionid|deviceid|token|secret|password|passphrase|credential|credentials|apikey|authorization|cookie)(?:$|[_-]|[A-Z])/iu;
const SECRET_KEY = EXCLUDED_KEY;
const ABS_PATH = /^(?:~?\/|\/Users\/|\/home\/|\/Applications\/|\/private\/|\/tmp\/|\/var\/|\/opt\/|[A-Za-z]:[\\/]|\\\\)/u;
const SCHEME_LOCAL = /^(?:file|link):/iu;
const OMIT = Symbol('omit');

export function defaultWhitelist() {
  return [...PRESET_DESKTOP_ONLY];
}

export function normalizeWhitelist(value) {
  const list = Array.isArray(value) ? value : defaultWhitelist();
  return [...new Set(list.filter((name) => typeof name === 'string' && name && !LOCKED_DESKTOP_SET.has(name) && !LOCKED_TARGET_SET.has(name)))].sort();
}

export function pluginGroup(name) {
  if (LOCKED_DESKTOP_SET.has(name)) return 'locked-desktop';
  if (LOCKED_TARGET_SET.has(name)) return 'locked-target';
  if (OFFICIAL(name)) return 'official';
  return 'third-party';
}

function isMachineValue(value, key = '') {
  if (MACHINE_KEY.test(key)) return true;
  if (typeof value !== 'string') return false;
  const text = value.trim();
  return Boolean(text && (ABS_PATH.test(text) || SCHEME_LOCAL.test(text) || MACHINE_SPEC.test(text) || /^~(?:\/|$)/u.test(text)));
}

/** Whether a patch entry carries a value that belongs to this machine only. */
export function patchExclusion(block) {
  if (typeof block !== 'string' || !block) return null;
  const lines = block.split(/\r?\n/u);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const match = /^(\s*)([A-Za-z0-9_.-]+):(?:\s*(.*))?$/u.exec(line);
    if (!match) continue;
    const [, indent, key, raw = ''] = match;
    const value = raw.trim().replace(/^(['"])(.*)\1$/u, '$2');
    if (key === 'name' || key === 'id') continue;
    if (EXCLUDED_KEY.test(key) || isMachineValue(value, key)) {
      const kind = EXCLUDED_KEY.test(key) ? 'secret-or-credential' : 'machine-specific';
      return { reason: kind, field: `${key}${value ? '' : `@line${index + 1}`}` };
    }
    // Block scalars and list entries below the key are checked as scalar text.
    if (value === '|' || value === '>' || value === '') {
      for (let next = index + 1; next < lines.length; next += 1) {
        const child = lines[next];
        if (!child.trim()) continue;
        const childIndent = child.length - child.trimStart().length;
        if (childIndent <= indent.length && !child.trimStart().startsWith('-')) break;
        const scalar = child.trim().replace(/^-\s*/u, '').replace(/^(['"])(.*)\1$/u, '$2');
        if (isMachineValue(scalar, key)) return { reason: 'machine-specific', field: key };
      }
    }
  }
  return null;
}

export function entryName(block) {
  const match = /^\s*(?:name|plugin):\s*(['"]?)([^'"\s#]+)\1\s*$/mu.exec(block);
  return match ? match[2] : null;
}

function patchHeader(text) {
  if (typeof text !== 'string') return '';
  const match = /^- id:/mu.exec(text);
  return match ? text.slice(0, match.index) : text;
}

function ownerOf(entry, owners) {
  return owners?.[entry.id] ?? entryName(entry.block) ?? entry.id;
}

function stableEntries(text) {
  return parsePatchEntries(text ?? '');
}

function isPortableDesktopDependency(name, spec) {
  if (pluginGroup(name) !== 'third-party') return null;
  if (typeof spec !== 'string' || !spec) return 'invalid-spec';
  if (MACHINE_SPEC.test(spec) || ABS_PATH.test(spec.trim())) return 'local-source';
  return null;
}

/**
 * Strict mirror of package dependencies and enabled bundles.
 * Whitelisted plugins and the target-only Guest are left untouched.
 */
export function planPluginMirror({ desktop = {}, target = {}, whitelist = [], autoIncompatible = {} } = {}) {
  const white = new Set(normalizeWhitelist(whitelist));
  const desktopDeps = desktop.dependencies && typeof desktop.dependencies === 'object' ? desktop.dependencies : {};
  const targetDeps = target.dependencies && typeof target.dependencies === 'object' ? target.dependencies : {};
  const dependencies = { ...targetDeps };
  const install = [], remove = [], exclusions = [];
  for (const [name, spec] of Object.entries(desktopDeps)) {
    const group = pluginGroup(name);
    if (group === 'locked-desktop' || group === 'locked-target' || white.has(name)) continue;
    if (group === 'official') continue; // Official package versions follow the aligned DSH installation.
    const localReason = isPortableDesktopDependency(name, spec);
    if (localReason) {
      exclusions.push({ scope: 'plugin', target: name, field: 'spec', reason: localReason });
      continue;
    }
    const incompatible = autoIncompatible[name];
    if (incompatible && incompatible.version === spec) {
      // Keep the target's last working version (if any); no retry until version/spec changes.
      continue;
    }
    if (targetDeps[name] !== spec) {
      install.push({ name, spec, reason: targetDeps[name] === undefined ? 'missing' : 'update' });
      dependencies[name] = spec;
    }
  }
  // Remove every target-only third-party plugin unless it is whitelisted. A
  // Desktop plugin skipped as local/incompatible keeps the target's old copy.
  const keepOld = new Set();
  for (const [name, spec] of Object.entries(desktopDeps)) {
    if (pluginGroup(name) !== 'third-party' || white.has(name)) continue;
    if (isPortableDesktopDependency(name, spec) || autoIncompatible[name]?.version === spec) keepOld.add(name);
  }
  for (const name of Object.keys(targetDeps)) {
    if (name in desktopDeps || white.has(name)) continue;
    const group = pluginGroup(name);
    if (group === 'locked-target' || group === 'official') continue;
    if (keepOld.has(name)) continue;
    remove.push(name);
    delete dependencies[name];
  }
  // A remote copy of Desktop-only infrastructure is an error the mirror fixes.
  for (const name of LOCKED_DESKTOP) {
    if (name in targetDeps && !remove.includes(name)) { remove.push(name); delete dependencies[name]; }
  }

  const toNames = (list) => (Array.isArray(list) ? list : []).map((item) => typeof item === 'string' ? item : typeof item?.name === 'string' ? item.name : null).filter(Boolean);
  const desktopBundles = toNames(desktop.bundles);
  const targetBundles = toNames(target.bundles);
  const desired = [];
  const add = (name) => { if (!desired.includes(name)) desired.push(name); };
  for (const name of targetBundles) {
    const group = pluginGroup(name);
    if (group === 'locked-target' || white.has(name)) { add(name); continue; }
    // A target-only official package stays as a platform difference. If the
    // official package exists on Desktop but its bundle is disabled there, the
    // target's enabled copy must follow Desktop and be removed.
    if (group === 'official' && !desktopBundles.includes(name) && !(name in desktopDeps)) { add(name); continue; }
    if (name in desktopDeps && keepOld.has(name)) { add(name); continue; }
    if (!desktopBundles.includes(name) && !(name in desktopDeps)) continue; // Drop target-only bundles.
    if (desktopBundles.includes(name)) continue; // Ordered below from the Desktop.
  }
  for (const name of desktopBundles) {
    const group = pluginGroup(name);
    if (group === 'locked-desktop' || group === 'locked-target' || white.has(name)) continue;
    if (keepOld.has(name)) continue;
    add(name);
  }
  // Preserve target order for retained entries, then append additions in Desktop order.
  const ordered = [
    ...targetBundles.filter((name) => desired.includes(name)),
    ...desired.filter((name) => !targetBundles.includes(name)),
  ];
  return {
    dependencies,
    bundles: ordered,
    install,
    remove,
    exclusions,
    manifestChanged: JSON.stringify(dependencies) !== JSON.stringify(targetDeps) || JSON.stringify(ordered) !== JSON.stringify(targetBundles),
  };
}

/**
 * Strict mirror of plugin-owned profile patch entries. Existing remote entries
 * are overwritten for synced plugins, removed for target-only third-party
 * settings, and preserved for whitelisted plugins, incompatible owners, rejected
 * ids and machine-specific local entries.
 */
export function planPatchMirror({ desktopText = '', targetText = '', whitelist = [], owners = {}, autoIncompatible = {}, rejected = [] } = {}) {
  const white = new Set(normalizeWhitelist(whitelist));
  const rejectedSet = new Set(Array.isArray(rejected) ? rejected : []);
  const desktopEntries = stableEntries(desktopText);
  const targetEntries = stableEntries(targetText);
  const targetById = new Map(targetEntries.map((entry) => [entry.id, entry]));
  const incompatible = new Set(Object.keys(autoIncompatible));
  const preserved = new Map(); // target entries kept as-is
  const keepTarget = (entry) => { if (!preserved.has(entry.id)) preserved.set(entry.id, entry.block); };
  const exclusions = [];
  const result = [];
  const handled = new Set();
  for (const entry of desktopEntries) {
    const owner = ownerOf(entry, owners);
    const group = pluginGroup(owner);
    if (group === 'locked-desktop') continue;
    if (white.has(owner)) { const old = targetById.get(entry.id); if (old) keepTarget(old); continue; }
    if (group === 'locked-target') { const old = targetById.get(entry.id); if (old) keepTarget(old); continue; }
    const old = targetById.get(entry.id);
    if (incompatible.has(owner)) { if (old) keepTarget(old); continue; }
    if (rejectedSet.has(entry.id)) {
      if (old) keepTarget(old);
      exclusions.push({ scope: 'config', target: owner, field: entry.id, reason: 'rejected-by-host' });
      continue;
    }
    const excluded = patchExclusion(entry.block);
    if (excluded) {
      if (old) keepTarget(old);
      exclusions.push({ scope: 'config', target: owner, field: entry.id, reason: excluded.reason, detail: excluded.field });
      continue;
    }
    result.push({ id: entry.id, block: entry.block.endsWith('\n') ? entry.block : `${entry.block}\n` });
    handled.add(entry.id);
  }
  // Target-only entries: keep the ones owned by whitelisted paths, incompatible
  // plugins, or machine-specific values. Everything else is outside Desktop's
  // managed source and is removed.
  for (const entry of targetEntries) {
    if (handled.has(entry.id)) continue;
    const owner = ownerOf(entry, owners);
    const group = pluginGroup(owner);
    if (white.has(owner) || group === 'locked-target' || incompatible.has(owner) || rejectedSet.has(entry.id)) {
      keepTarget(entry); continue;
    }
    const excluded = patchExclusion(entry.block);
    if (excluded) {
      keepTarget(entry);
      if (!desktopEntries.some((row) => row.id === entry.id)) {
        exclusions.push({ scope: 'config', target: owner, field: entry.id, reason: excluded.reason, detail: 'preserved-remote' });
      }
      continue;
    }
    // No Desktop source for this entry: remove it (strict mirror).
  }
  const merged = new Map(preserved);
  for (const entry of result) merged.set(entry.id, entry.block);
  // Preserve original target order for kept blocks, append new Desktop entries.
  const order = [...targetEntries.map((entry) => entry.id).filter((id) => merged.has(id)),
    ...result.map((entry) => entry.id).filter((id) => !targetById.has(id))];
  const seen = new Set();
  const blocks = [];
  for (const id of order) {
    if (seen.has(id) || !merged.has(id)) continue;
    seen.add(id);
    const block = merged.get(id);
    blocks.push(block.endsWith('\n') ? block : `${block}\n`);
  }
  const header = targetText ? patchHeader(targetText) : patchHeader(desktopText);
  const text = blocks.length === 0 ? (header || '') : `${header || ''}${blocks.join('\n')}`;
  // The parser normalizes block boundaries (notably blank lines between
  // entries). If the resulting entries are identical to the remote file, keep
  // the remote bytes so an otherwise unchanged Desktop never triggers a
  // rewrite or Host restart just because formatting differed.
  const sameEntries = blocks.length === targetEntries.length
    && targetEntries.every((entry, index) => entry.block.replace(/\s+$/u, '') === blocks[index].replace(/\s+$/u, ''));
  if (sameEntries && targetText) {
    return {
      text: targetText, changed: false, ids: [...seen], exclusions,
      removed: [],
    };
  }
  const normalized = text.replace(/\s+$/u, '');
  const current = String(targetText ?? '').replace(/\s+$/u, '');
  return {
    text,
    changed: normalized !== current,
    ids: [...seen],
    exclusions,
    removed: targetEntries.filter((entry) => !merged.has(entry.id)).map((entry) => entry.id),
  };
}

/** Preference paths that are neither machine state nor secrets. */
export function preferenceOwner(targetPath, knownPlugins = []) {
  const parts = String(targetPath).split('/');
  if (parts[0] === 'storages' && parts.length >= 3) return parts[1];
  const name = parts.at(-1) ?? '';
  if (parts[0] === 'profiles' && PROFILE_FILE.test(name) && !EXCLUDED_FILE.test(name)) {
    const stem = name.slice(5, -5); // .dsh-<stem>.json
    let best = null;
    for (const plugin of knownPlugins) {
      const normalized = plugin.replace(/^@[^/]+\//u, '').replace(/^dsh-/u, '');
      if (stem === plugin || stem.startsWith(`${plugin}-`) || stem.startsWith(`${plugin}.`)
        || stem === normalized || stem.startsWith(`${normalized}-`) || stem.startsWith(`${normalized}.`)) {
        if (!best || plugin.length > best.length) best = plugin;
      }
    }
    return best ?? null;
  }
  return null;
}

/** Credential references explicitly named by whitelisted plugins' own settings. */
export function collectCredentialOwners({ whitelist = [], owners = {}, knownPlugins = [], patchText = '', preferences = [], knownRefs = [] } = {}) {
  const white = new Set(normalizeWhitelist(whitelist));
  const refs = new Set(Array.isArray(knownRefs) ? knownRefs : []);
  if (refs.size === 0 || white.size === 0) return {};
  const ownersByRef = {};
  const refPattern = new RegExp(`(?<![A-Za-z0-9_])(?:${[...refs].map((ref) => ref.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('|')})(?![A-Za-z0-9_])`, 'gu');
  const scan = (plugin, text) => {
    if (!plugin || !white.has(plugin) || typeof text !== 'string') return;
    for (const match of text.matchAll(refPattern)) if (!ownersByRef[match[0]]) ownersByRef[match[0]] = plugin;
  };
  for (const entry of stableEntries(patchText)) {
    const owner = ownerOf(entry, owners);
    if (white.has(owner)) scan(owner, entry.block);
  }
  const pluginNames = [...new Set([...knownPlugins, ...Object.values(owners ?? {})].filter((name) => typeof name === 'string'))];
  for (const file of Array.isArray(preferences) ? preferences : []) {
    if (!file?.target || typeof file.text !== 'string') continue;
    const owner = preferenceOwner(file.target, pluginNames);
    if (!white.has(owner)) continue;
    let match = false;
    try {
      const value = JSON.parse(file.text);
      const visit = (item) => {
        if (match) return;
        if (typeof item === 'string') { if (refs.has(item)) { ownersByRef[item] = ownersByRef[item] ?? owner; match = true; } }
        else if (Array.isArray(item)) item.forEach(visit);
        else if (item && typeof item === 'object') Object.values(item).forEach(visit);
      };
      visit(value);
    } catch { /* non-JSON content is not a credential reference */ }
  }
  return ownersByRef;
}

export function isPreferenceCandidatePath(targetPath) {
  const parts = String(targetPath).split('/');
  if (parts.length < 3) return false;
  if (parts[0] === 'storages') {
    return /^[^/]+\.json$/u.test(parts.at(-1)) && !EXCLUDED_FILE.test(parts[1]) && !EXCLUDED_FILE.test(parts.at(-1)) && !STATEFUL_FILE.test(parts.at(-1));
  }
  if (parts[0] === 'profiles' && parts[1] === 'web') {
    const name = parts.at(-1);
    return PROFILE_FILE.test(name) && !EXCLUDED_FILE.test(name);
  }
  return false;
}

function projectJson(local, remote, field, exclusions) {
  if (local === null || typeof local !== 'object') return local;
  if (Array.isArray(local)) {
    const result = [];
    for (let index = 0; index < local.length; index += 1) {
      const value = projectJson(local[index], Array.isArray(remote) ? remote[index] : undefined, `${field}[${index}]`, exclusions);
      if (value !== OMIT) result.push(value);
    }
    return result;
  }
  const result = {};
  const source = remote && typeof remote === 'object' && !Array.isArray(remote) ? remote : {};
  for (const [key, value] of Object.entries(local)) {
    const path = field ? `${field}.${key}` : key;
    if (isMachineValue(value, key)) {
      exclusions.push({ scope: 'preference', field: path, reason: EXCLUDED_KEY.test(key) ? 'secret-or-credential' : 'machine-specific' });
      if (Object.hasOwn(source, key)) result[key] = structuredClone(source[key]);
      continue;
    }
    const projected = projectJson(value, source[key], path, exclusions);
    if (projected !== OMIT) result[key] = projected;
  }
  for (const [key, value] of Object.entries(source)) {
    if (Object.hasOwn(local, key)) continue;
    if (MACHINE_KEY.test(key) || isMachineValue(value, key)) {
      exclusions.push({ scope: 'preference', field: field ? `${field}.${key}` : key, reason: EXCLUDED_KEY.test(key) ? 'secret-or-credential' : 'machine-specific' });
      result[key] = structuredClone(value);
    }
  }
  return result;
}

/**
 * Projects plugin preferences and remote-only files. `local` maps target paths
 * (profiles/web/... or storages/<plugin>/...) to text, `remote` maps all files
 * currently present to text. Returns exact writes and deletions.
 */
export function planPreferenceMirror({ local = {}, remote = {}, whitelist = [], knownPlugins = [], protectedPrefixes = [] } = {}) {
  const white = new Set(normalizeWhitelist(whitelist));
  const writes = [], unchanged = [], deletes = [], exclusions = [];
  for (const [target, text] of Object.entries(local)) {
    const owner = preferenceOwner(target, knownPlugins);
    if (owner && white.has(owner)) continue;
    let localValue, remoteValue;
    try { localValue = JSON.parse(text); } catch { continue; }
    if (!localValue || typeof localValue !== 'object' || Array.isArray(localValue)) continue;
    const localExcluded = [];
    try { remoteValue = target in remote ? JSON.parse(remote[target]) : undefined; } catch { remoteValue = undefined; }
    const projected = projectJson(localValue, remoteValue, '', localExcluded);
    for (const item of localExcluded) exclusions.push({ ...item, target });
    const output = `${JSON.stringify(projected, null, 2)}\n`;
    const current = remote[target];
    if (current === output || (current !== undefined && JSON.stringify(JSON.parse(current)) === JSON.stringify(projected))) {
      unchanged.push(target);
    } else {
      writes.push({ target, text: output, owner });
    }
  }
  const localKeys = new Set(Object.keys(local));
  for (const target of Object.keys(remote)) {
    if (localKeys.has(target)) continue;
    const owner = preferenceOwner(target, knownPlugins);
    if (owner && white.has(owner)) continue;
    if (protectedPrefixes.some((prefix) => target.startsWith(prefix))) continue;
    let candidate;
    try { candidate = JSON.parse(remote[target]); } catch { continue; }
    if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)
      && ('sessionId' in candidate || 'pid' in candidate || 'host' in candidate)) continue;
    deletes.push(target);
  }
  return { writes, unchanged, deletes, exclusions };
}

/**
 * API key/static-token ownership. `desktop` is a map ref -> secret value, only
 * used to produce the `set` operations for the executor; public status and the
 * persisted store never receive this result's secret values.
 */
export function planCredentialMirror({ desktop = {}, target = {}, managed = [], ownerOf = () => null, whitelist = [], desktopFingerprints = null, targetFingerprints = null } = {}) {
  const white = new Set(normalizeWhitelist(whitelist));
  const previous = new Set(Array.isArray(managed) ? managed : []);
  const nextManaged = [];
  const set = [], unset = [], unchanged = [], skipped = [];
  for (const [ref, value] of Object.entries(desktop)) {
    const owner = ownerOf(ref);
    if (owner && white.has(owner)) { skipped.push({ ref, reason: 'whitelisted-plugin' }); continue; }
    nextManaged.push(ref);
    const same = desktopFingerprints && targetFingerprints
      ? desktopFingerprints[ref] !== undefined && desktopFingerprints[ref] === targetFingerprints[ref]
      : target[ref] === value;
    if (same) { unchanged.push(ref); continue; }
    set.push({ ref, value });
  }
  for (const ref of previous) {
    if (Object.hasOwn(desktop, ref)) continue;
    // Only credentials this Desktop previously managed are removed.
    unset.push(ref);
  }
  const nextFingerprints = {};
  for (const ref of nextManaged) if (desktopFingerprints?.[ref]) nextFingerprints[ref] = desktopFingerprints[ref];
  return { set, unset, unchanged, skipped, nextManaged: nextManaged.sort(), nextFingerprints };
}

export function buildTargetProjection({
  desktop = {}, target = {}, whitelist = [], owners = {}, autoIncompatible = {},
  rejectedConfig = [], rejectedPreferences = [], managedCredentials = [], credentialOwners = {}, protectedPrefixes = [],
  credentialFingerprints = null, desktopCredentialFingerprints = null,
} = {}) {
  const known = [...new Set([...Object.keys(desktop.dependencies ?? {}), ...Object.keys(target.dependencies ?? {}), ...(desktop.knownPlugins ?? []), ...(target.knownPlugins ?? [])])].sort();
  const plugins = planPluginMirror({ desktop, target, whitelist, autoIncompatible });
  const patch = planPatchMirror({
    desktopText: desktop.patchText ?? '', targetText: target.patchText ?? '', whitelist, owners,
    autoIncompatible, rejected: rejectedConfig,
  });
  const localPrefs = {};
  for (const file of desktop.preferences ?? []) if (file?.target && typeof file.text === 'string') localPrefs[file.target] = file.text;
  const remotePrefs = target.preferences ?? {};
  const preferences = planPreferenceMirror({
    local: localPrefs, remote: remotePrefs, whitelist, knownPlugins: known, protectedPrefixes,
  });
  for (const targetPath of rejectedPreferences) {
    const index = preferences.writes.findIndex((item) => item.target === targetPath);
    if (index >= 0) { preferences.writes.splice(index, 1); preferences.unchanged.push(targetPath); }
  }
  const credentials = planCredentialMirror({
    desktop: desktop.credentials ?? {}, target: target.credentials ?? {}, managed: managedCredentials,
    ownerOf: (ref) => credentialOwners[ref] ?? null, whitelist,
    desktopFingerprints: desktopCredentialFingerprints, targetFingerprints: credentialFingerprints,
  });
  const exclusions = [...plugins.exclusions, ...patch.exclusions, ...preferences.exclusions];
  const changed = plugins.install.length > 0 || plugins.remove.length > 0 || plugins.manifestChanged
    || patch.changed || preferences.writes.length > 0 || preferences.deletes.length > 0
    || credentials.set.length > 0 || credentials.unset.length > 0;
  return { plugins, patch, preferences, credentials, exclusions, changed, known };
}
