// Pure Desktop -> remote Web projection.
//
// Desktop is the source of truth for packages, bundle enablement, DSH plugin
// Config and credentials. Only configuration described by a plugin's DSH
// Config schema is projected; plugin-private storage files are not part of the
// sync contract. All rules in this module are pure and shared by the automatic
// coordinator and the manual sync endpoint.

import { parse, stringify as stringifyYaml } from 'yaml';

import { parsePatchEntries } from '../remote-config.js';
import { projectConfigWithSchema } from './config-schema.js';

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
const ABS_PATH = /^(?:~?\/|\/Users\/|\/home\/|\/Applications\/|\/private\/|\/tmp\/|\/var\/|\/opt\/|[A-Za-z]:[\\/]|\\\\)/u;
const SCHEME_LOCAL = /^(?:file|link):/iu;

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

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isPortableDesktopDependency(name, spec) {
  if (pluginGroup(name) !== 'third-party') return null;
  if (typeof spec !== 'string' || !spec) return 'invalid-spec';
  if (MACHINE_SPEC.test(spec) || ABS_PATH.test(spec.trim()) || SCHEME_LOCAL.test(spec.trim())) return 'local-source';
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

function parseEntryObject(block) {
  try {
    const parsed = parse(block, { logLevel: 'silent' });
    if (Array.isArray(parsed) && parsed.length === 1 && isPlainObject(parsed[0])) return parsed[0];
    if (isPlainObject(parsed)) return parsed;
  } catch {
    return null;
  }
  return null;
}

function serializeEntryObject(entry) {
  const text = stringifyYaml([entry], { lineWidth: 0 });
  return text.endsWith('\n') ? text : `${text}\n`;
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map((item) => canonical(item)).join(',')}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value).filter((key) => value[key] !== undefined).sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * Strict mirror of DSH plugin Config patch entries.
 *
 * Only entries with a DSH Config schema are managed. Fields with schema role
 * `secret` or machine-local values are excluded at field granularity and keep
 * the remote value at the same path. Entries without a schema are ignored
 * (their remote block stays untouched).
 */
export function planPatchMirror({
  desktopText = '', targetText = '', whitelist = [], owners = {}, autoIncompatible = {}, rejected = [], configSchemas = {},
} = {}) {
  const white = new Set(normalizeWhitelist(whitelist));
  const rejectedSet = new Set(Array.isArray(rejected) ? rejected : []);
  const desktopEntries = stableEntries(desktopText);
  const targetEntries = stableEntries(targetText);
  const targetById = new Map(targetEntries.map((entry) => [entry.id, entry]));
  const incompatible = new Set(Object.keys(autoIncompatible));
  const preserved = new Map();
  const keepTarget = (entry) => { if (!preserved.has(entry.id)) preserved.set(entry.id, entry.block); };
  const exclusions = [];
  const result = [];
  const handled = new Set();
  const schemaFor = (entry, owner) => configSchemas?.[entry.id] ?? configSchemas?.[owner] ?? null;

  for (const entry of desktopEntries) {
    const owner = ownerOf(entry, owners);
    const group = pluginGroup(owner);
    if (group === 'locked-desktop') continue;
    const old = targetById.get(entry.id);
    if (white.has(owner) || group === 'locked-target') { if (old) keepTarget(old); continue; }
    if (incompatible.has(owner)) { if (old) keepTarget(old); continue; }
    if (rejectedSet.has(entry.id)) {
      if (old) keepTarget(old);
      exclusions.push({ scope: 'config', target: owner, field: entry.id, reason: 'rejected-by-host' });
      continue;
    }
    const schema = schemaFor(entry, owner);
    if (!schema) {
      if (old) keepTarget(old);
      exclusions.push({ scope: 'config', target: owner, field: entry.id, reason: 'unsupported-config-schema' });
      continue;
    }
    const localEntry = parseEntryObject(entry.block);
    if (!localEntry) {
      if (old) keepTarget(old);
      exclusions.push({ scope: 'config', target: owner, field: entry.id, reason: 'unsupported-yaml' });
      continue;
    }
    const targetEntry = old ? parseEntryObject(old.block) : null;
    if (old && !targetEntry) {
      keepTarget(old);
      exclusions.push({ scope: 'config', target: owner, field: entry.id, reason: 'unsupported-yaml' });
      continue;
    }
    handled.add(entry.id);
    if (!Object.hasOwn(localEntry, 'config')) {
      // Entries that only toggle/remove a row (no Config payload) are copied as-is.
      if (old && canonical(localEntry) === canonical(targetEntry)) { keepTarget(old); continue; }
      result.push({ id: entry.id, block: entry.block.endsWith('\n') ? entry.block : `${entry.block}\n` });
      continue;
    }
    const remoteConfig = targetEntry?.config;
    const projected = projectConfigWithSchema(localEntry.config, remoteConfig, schema);
    if (!projected.supported) {
      if (old) keepTarget(old);
      exclusions.push({ scope: 'config', target: owner, field: entry.id, reason: 'unsupported-config-schema' });
      continue;
    }
    for (const item of projected.exclusions) {
      exclusions.push({
        scope: 'config', target: owner,
        field: item.path ? `${entry.id}.${item.path}` : entry.id,
        reason: item.reason,
      });
    }
    // If local Config contained only excluded fields (for example a secret) and
    // no remote block exists, there is nothing portable to write for this entry.
    if (projected.value === undefined
      || (!old && isPlainObject(projected.value) && Object.keys(projected.value).length === 0)) {
      if (old) keepTarget(old);
      continue;
    }
    const nextEntry = { ...structuredClone(localEntry), config: projected.value };
    if (old && canonical(nextEntry) === canonical(targetEntry)) {
      keepTarget(old);
      continue;
    }
    if (!old && canonical(nextEntry) === canonical(localEntry)) {
      // No field was dropped or changed: keep the authored Desktop block as-is.
      result.push({ id: entry.id, block: entry.block.endsWith('\n') ? entry.block : `${entry.block}\n` });
      continue;
    }
    result.push({ id: entry.id, block: serializeEntryObject(nextEntry) });
  }

  for (const entry of targetEntries) {
    if (handled.has(entry.id)) continue;
    if (preserved.has(entry.id)) continue;
    const owner = ownerOf(entry, owners);
    const group = pluginGroup(owner);
    if (white.has(owner) || group === 'locked-target' || incompatible.has(owner) || rejectedSet.has(entry.id)) {
      keepTarget(entry); continue;
    }
    const schema = schemaFor(entry, owner);
    const parsed = parseEntryObject(entry.block);
    if (!schema || !parsed) {
      // Not part of the DSH Config contract: leave the remote-only block alone.
      keepTarget(entry);
      continue;
    }
    if (Object.hasOwn(parsed, 'config')) {
      const checked = projectConfigWithSchema(parsed.config, parsed.config, schema);
      if (checked.exclusions.some((item) => item.reason === 'secret-or-credential' || item.reason === 'machine-specific')) {
        // A remote-only entry carrying secret or machine-local values is not
        // ours to delete.
        keepTarget(entry);
        continue;
      }
    }
    // A schema-backed remote-only override with no Desktop source is removed.
  }

  const merged = new Map(preserved);
  for (const entry of result) merged.set(entry.id, entry.block);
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
  // Unchanged entries keep remote raw bytes; avoid rewriting for formatting differences.
  const sameEntries = blocks.length === targetEntries.length
    && targetEntries.every((entry, index) => entry.block.replace(/\s+$/u, '') === blocks[index].replace(/\s+$/u, ''));
  if (sameEntries && targetText) {
    return { text: targetText, changed: false, ids: [...seen], changedIds: [], exclusions, removed: [] };
  }
  const normalized = text.replace(/\s+$/u, '');
  const current = String(targetText ?? '').replace(/\s+$/u, '');
  const removed = targetEntries.filter((entry) => !merged.has(entry.id)).map((entry) => entry.id);
  const changedIds = [
    ...result.filter((entry) => {
      const old = targetById.get(entry.id);
      return !old || old.block.replace(/\s+$/u, '') !== entry.block.replace(/\s+$/u, '');
    }).map((entry) => entry.id),
    ...removed,
  ];
  return {
    text,
    changed: normalized !== current,
    ids: [...seen],
    changedIds: [...new Set(changedIds)],
    exclusions,
    removed,
  };
}

/** Credential references explicitly named by whitelisted plugins' own Config entries. */
export function collectCredentialOwners({ whitelist = [], owners = {}, knownPlugins = [], patchText = '', knownRefs = [] } = {}) {
  const white = new Set(normalizeWhitelist(whitelist));
  const refs = new Set(Array.isArray(knownRefs) ? knownRefs : []);
  if (refs.size === 0 || white.size === 0) return {};
  const ownersByRef = {};
  const refPattern = new RegExp(`(?<![A-Za-z0-9_])(?:${[...refs].map((ref) => ref.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('|')})(?![A-Za-z0-9_])`, 'gu');
  for (const entry of stableEntries(patchText)) {
    const owner = ownerOf(entry, owners);
    if (!white.has(owner)) continue;
    for (const match of entry.block.matchAll(refPattern)) if (!ownersByRef[match[0]]) ownersByRef[match[0]] = owner;
  }
  return ownersByRef;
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
  credentialFingerprints = null, desktopCredentialFingerprints = null, configSchemas = {},
} = {}) {
  const known = [...new Set([...Object.keys(desktop.dependencies ?? {}), ...Object.keys(target.dependencies ?? {}), ...(desktop.knownPlugins ?? []), ...(target.knownPlugins ?? [])])].sort();
  const plugins = planPluginMirror({ desktop, target, whitelist, autoIncompatible });
  const patch = planPatchMirror({
    desktopText: desktop.patchText ?? '', targetText: target.patchText ?? '', whitelist, owners,
    autoIncompatible, rejected: rejectedConfig, configSchemas,
  });
  // Plugin-private preference files are outside the DSH Config contract. The
  // empty structure remains in the projection so callers/UI report zero sync.
  const preferences = { writes: [], unchanged: [], deletes: [], exclusions: [] };
  const credentials = planCredentialMirror({
    desktop: desktop.credentials ?? {}, target: target.credentials ?? {}, managed: managedCredentials,
    ownerOf: (ref) => credentialOwners[ref] ?? null, whitelist,
    desktopFingerprints: desktopCredentialFingerprints, targetFingerprints: credentialFingerprints,
  });
  const exclusions = [...plugins.exclusions, ...patch.exclusions];
  const changed = plugins.install.length > 0 || plugins.remove.length > 0 || plugins.manifestChanged
    || patch.changed || credentials.set.length > 0 || credentials.unset.length > 0;
  return { plugins, patch, preferences, credentials, exclusions, changed, known };
}
