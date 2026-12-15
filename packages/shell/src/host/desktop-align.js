// Pure desktop -> web alignment for the local upgrade path. Every function
// takes plain inventories and returns the next state plus the reasons for any
// skipped item; no filesystem, npm or process access happens here.
//
// Inventory shape: { dependencies: { name: spec }, bundles: string[], patchText: string|null }.

import { appendConfigEntry, configSignature, entryConfigLines, entryName, parsePatch, replaceEntryConfig } from './patch-text.js';

export const WEB_BUNDLE = '@deepseek-ai/dsh-web-app';
export const OFFICIAL_SCOPE = '@deepseek-ai/';

/** Plugins that must never be copied from desktop; the shell brings its own SSH dependency. */
export const EXCLUDED_PACKAGES = Object.freeze(['dsh-workspace-shell', 'dsh-pet', '@local/dsh-preset-whale-maid', '@xmanrui/dsh-im', '@local/dsh-ssh-remote']);

/** Config entries whose values are machine-specific or intentionally narrower on web. */
export const RESERVED_PATCH_IDS = Object.freeze(['llm-deepseek-account', 'plugin-manager']);

const DEPENDENCY_NAME = /^(?:@[A-Za-z0-9][A-Za-z0-9._~-]*\/)?[A-Za-z0-9][A-Za-z0-9._~-]*$/u, UNSAFE_QUERY = /[?&](?:token|access[_-]?token|auth|api[_-]?key|password|passwd|secret|key)=/iu;
const mapRecord = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const dependencyMap = (input) => mapRecord(input && typeof input === 'object' ? input.dependencies : null);
const bundleList = (input) => input && typeof input === 'object' && Array.isArray(input.bundles) ? input.bundles : [];
const patchTextOf = (input) => typeof input?.patchText === 'string' ? input.patchText : '';
const excludedSet = (excluded) => new Set(Array.isArray(excluded) ? excluded : EXCLUDED_PACKAGES);
export const isDependencyName = (name) => typeof name === 'string' && DEPENDENCY_NAME.test(name);
export const isOfficialPackage = (name) => typeof name === 'string' && name.startsWith(OFFICIAL_SCOPE);

/**
 * Dependency source class. Only registry specs, `github:`/`git+`, `file:` and
 * `link:` are supported; every other protocol or malformed value is rejected.
 */
export function dependencySource(spec) {
  if (typeof spec !== 'string' || spec === '' || spec.trim() !== spec) return 'invalid';
  const source = /^(?:github:|git\+)/u.test(spec) ? 'git' : /^(?:file:|link:)/u.test(spec) ? 'path' : null;
  return source ?? (/^[A-Za-z][A-Za-z0-9+.-]*:/u.test(spec) || /[\s\u0000-\u001f\u007f]/u.test(spec) ? 'invalid' : 'registry');
}

/** Rejects specs carrying URL credentials or suspicious query parameters. */
export function unsafeDependencySpec(spec) {
  return typeof spec !== 'string' || spec === '' || spec.trim() !== spec || /[\u0000-\u001f\u007f]/u.test(spec) || /\/\/[^/\s]*@/u.test(spec) || UNSAFE_QUERY.test(spec);
}

/** Bundle names may arrive plain or as loader objects. */
export function bundleName(value) {
  if (typeof value === 'string') return value.trim() || null;
  const key = value && typeof value === 'object' ? ['name', 'package', 'spec'].find((item) => typeof value[item] === 'string' && value[item].trim()) : null;
  return key ? value[key].trim() : null;
}

function planDependencies({ web, desktop, latest = {}, dshVersion = null, excluded = EXCLUDED_PACKAGES, self = false }) {
  const webDeps = dependencyMap(web), desktopDeps = self ? webDeps : dependencyMap(desktop), skip = self ? null : excludedSet(excluded);
  const dependencies = { ...webDeps }, changes = [];
  const apply = (name, spec) => {
    const existing = dependencies[name], published = latest[name];
    let desired = spec, reason = null;
    if (dependencySource(spec) === 'registry') {
      if (isOfficialPackage(name)) {
        const matched = dshVersion && typeof published === 'string' && published === dshVersion;
        if (dshVersion && !matched) reason = 'official-version-unavailable';
        desired = matched ? dshVersion : (existing ?? spec);
      } else if (typeof published === 'string' && published !== '') desired = published;
      else if (existing !== undefined) { reason = 'latest-unavailable'; desired = existing; }
    }
    if (reason) changes.push({ name, action: 'skip', from: existing ?? spec, reason });
    if (existing === undefined) changes.push({ name, action: 'add', to: desired });
    else if (desired === existing) return;
    else changes.push({ name, action: 'update', from: existing, to: desired });
    dependencies[name] = desired;
  };
  for (const [name, spec] of Object.entries(desktopDeps)) {
    // An added package keeps its desktop spec; only an existing web spec
    // records the missing registry answer as a reason.
    const reason = skip?.has(name) ? 'excluded' : !isDependencyName(name) ? 'invalid-name' : unsafeDependencySpec(spec) ? 'unsafe-spec' : !self && dependencySource(spec) === 'invalid' ? 'unsupported-spec' : null;
    if (reason) { changes.push({ name, action: 'skip', reason }); if (self) delete dependencies[name]; continue; }
    if (!self && dependencies[name] !== undefined && unsafeDependencySpec(dependencies[name])) { changes.push({ name, action: 'skip', reason: 'unsafe-spec' }); continue; }
    apply(name, spec);
  }
  // Official web-only dependencies also follow a DSH upgrade, but only when
  // npm publishes that exact version for them.
  if (!self && dshVersion) for (const [name, spec] of Object.entries(webDeps)) {
    if (desktopDeps[name] === undefined && isOfficialPackage(name) && !skip.has(name) && !unsafeDependencySpec(spec) && dependencySource(spec) === 'registry' && latest[name] === dshVersion) apply(name, spec);
  }
  return { dependencies, changes };
}

export const alignDependencies = ({ desktop, web, latest = {}, dshVersion = null, excluded = EXCLUDED_PACKAGES } = {}) => planDependencies({ web, desktop, latest, dshVersion, excluded });

/**
 * npm names whose latest version the caller must resolve before planning.
 * Registry latest is only used where the alignment rules actually apply.
 */
export function latestDependencyNames({ web, desktop, dshVersion = null } = {}) {
  const webDeps = dependencyMap(web), desktopDeps = desktop === undefined ? null : dependencyMap(desktop), names = new Set();
  const consider = (name, spec) => isDependencyName(name) && !unsafeDependencySpec(spec) && dependencySource(spec) === 'registry' && names.add(name);
  for (const [name, spec] of Object.entries(webDeps)) {
    const desktopSpec = desktopDeps?.[name];
    // A raw desktop spec wins over any registry lookup.
    if (desktopDeps && desktopSpec !== undefined) { if (dependencySource(desktopSpec) === 'registry') consider(name, spec); }
    else if (desktopDeps ? isOfficialPackage(name) && dshVersion : !isOfficialPackage(name) || dshVersion) {
      // Self upgrade: every registry dependency moves to latest (official ones
      // only when a new DSH version is being installed).
      consider(name, spec);
    }
  }
  if (desktopDeps) for (const [name, spec] of Object.entries(desktopDeps)) {
    // Added official packages follow the new DSH version; others keep the desktop spec.
    if (webDeps[name] === undefined && isOfficialPackage(name) && dshVersion) consider(name, spec);
  }
  return [...names];
}

export function alignBundles({ desktop, web, excluded = EXCLUDED_PACKAGES } = {}) {
  const skip = excludedSet(excluded), bundles = [...bundleList(web)], appended = [], skipped = [];
  const seen = new Set(bundles.map(bundleName).filter(Boolean));
  for (const value of bundleList(desktop)) {
    const name = bundleName(value);
    if (!name) skipped.push({ name: String(value), reason: 'invalid' });
    else if (skip.has(name)) skipped.push({ name, reason: 'excluded' });
    else if (!seen.has(name)) { seen.add(name); appended.push(name); }
  }
  return { bundles: [...bundles, ...appended], appended, skipped };
}

/**
 * Turns desktop patch entries into config-only operations. Only entries that
 * exist in the web combined config, are not excluded, are not reserved and
 * carry a `config` section are eligible; `disabled`-only entries never copy.
 */
export function alignPatch({ desktopPatch, webPatch, combineIds, excluded = EXCLUDED_PACKAGES, reserved = RESERVED_PATCH_IDS } = {}) {
  const skip = excludedSet(excluded), reservedIds = new Set(Array.isArray(reserved) ? reserved : RESERVED_PATCH_IDS);
  const ids = combineIds instanceof Set ? combineIds : new Set(Array.isArray(combineIds) ? combineIds : []);
  const [desktop, web] = [desktopPatch, webPatch].map((text) => parsePatch(typeof text === 'string' ? text : ''));
  const webEntries = new Map(web.entries.map((entry) => [entry.id, entry])), operations = [], skipped = [];
  for (const entry of desktop.entries) {
    const id = entry.id, name = entryName(entry), configLines = entryConfigLines(entry), existing = webEntries.get(id);
    const reason = !ids.has(id) ? 'not-in-combine' : name && skip.has(name) ? 'excluded' : reservedIds.has(id) ? 'reserved' : !configLines ? 'no-config' : !existing && !name ? 'no-name' : null;
    if (reason) skipped.push({ id, reason });
    else if (!existing) operations.push({ kind: 'append', id, name, configLines });
    else if (configSignature(existing) !== configSignature(entry)) operations.push({ kind: 'replace', id, configLines });
  }
  return { operations, skipped };
}

/** Applies planned patch operations in order, preserving the rest of the file. */
export function applyPatchOperations(text, operations) {
  let document = typeof text === 'string' ? text : '';
  for (const operation of operations ?? []) {
    if (operation?.kind === 'replace') document = replaceEntryConfig(document, operation.id, operation.configLines);
    else if (operation?.kind === 'append') document = appendConfigEntry(document, { id: operation.id, name: operation.name, configLines: operation.configLines });
    else throw new TypeError('unknown patch operation');
    if (document === null) throw new TypeError('patch entry disappeared during apply');
  }
  return document;
}

function finishPlan(mode, dependency, bundle, patch) {
  const { dependencies, changes } = dependency, { bundles, appended, skipped } = bundle;
  return { mode, dependencies, dependencyChanges: changes, bundles, bundleAppended: appended, bundleSkipped: skipped,
    patchOperations: patch.operations, patchSkipped: patch.skipped,
    pending: changes.some((change) => change.action === 'add' || change.action === 'update') || appended.length > 0 || patch.operations.length > 0 };
}

/** Full web-target plan: dependencies, bundles and config entries. */
export function computeAlignPlan({ desktop, web, combineIds, latest = {}, dshVersion = null, excluded = EXCLUDED_PACKAGES } = {}) {
  const dependency = alignDependencies({ desktop, web, latest, dshVersion, excluded }), bundle = alignBundles({ desktop, web, excluded });
  const patch = alignPatch({ desktopPatch: patchTextOf(desktop), webPatch: patchTextOf(web), combineIds, excluded });
  return finishPlan('align', dependency, bundle, patch);
}

/** Non-web target plan: only existing registry dependencies move to latest. */
export function computeSelfPlan({ web, latest = {}, dshVersion = null } = {}) {
  return finishPlan('self', planDependencies({ web, latest, dshVersion, self: true }), { bundles: [...bundleList(web)], appended: [], skipped: [] }, { operations: [], skipped: [] });
}
