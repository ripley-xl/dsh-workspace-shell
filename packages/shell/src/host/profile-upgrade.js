// Local Web Host upgrade executor: backup, optional global DSH install, stop
// the managed Host, rewrite package.json/cordis.patch.yml, pnpm install and
// dump-config validation, with a reverse-order restore on failure.
//
// pnpm 11 stops with ERR_PNPM_IGNORED_BUILDS when a new dependency ships build
// scripts it has not seen before. A profile upgrade installs the exact
// dependency set the plan asked for, so those builds are approved by the
// upgrade itself: the package names are written into `allowBuilds` in the
// profile's pnpm-workspace.yaml and the install is retried. Only packages the
// profile explicitly denies (`allowBuilds: name: false`) stay pending, and
// those are reported through `upgrade.ignoredBuilds` for the UI to surface.
//
// The service is deliberately independent of the runtime registry: callers
// pass the profile id, the version observed for that Host and (for non-current
// Hosts) a `stopHost` callback. All process access goes through ctx.subprocess.

import { promises as nodeFs } from 'node:fs';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import { applyPatchOperations, computeAlignPlan, computeSelfPlan, latestDependencyNames, WEB_BUNDLE } from './desktop-align.js';
import { entryConfigLines, parsePatch } from './patch-text.js';
import { createLatestVersionCache, isNewerVersion } from './registry.js';
import { profileIdentifier, readCombineIds, readProfileInventory } from './profile-inventory.js';

const DSH_PACKAGE = '@deepseek-ai/dsh', BACKUP_DIRECTORY = '.host-upgrades', WORKSPACE_FILE = 'pnpm-workspace.yaml';
const GUEST_PACKAGE = 'dsh-workspace-guest';
const localRequire = createRequire(import.meta.url);
const SEMVER = /^[vV]?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/u;
const BACKUP_FILES = Object.freeze(['package.json', 'cordis.patch.yml', 'pnpm-lock.yaml', 'pnpm-workspace.yaml']);
const MAX_COMMAND_TEXT = 4 * 1024 * 1024, MAX_IGNORED_BUILDS = 32, MAX_APPROVAL_ROUNDS = 3;
const SAFE_COMMAND = /^[^\0\r\n]{1,4096}$/u, IGNORED_BUILDS = /Ignored build scripts:[ \t]*([^\n]+)/u;
// pnpm reports registry packages as `name@1.2.3`, but git/file/link
// dependencies as `name@file:../x.tgz` or `name@https://…#sha`. Both forms are
// valid allowBuilds keys, so the charset carries the separators those specs use.
const IGNORED_BUILD_NAME = /^[A-Za-z0-9@/._#%+:~-]{1,512}$/u, SEMVER_SUFFIX = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/u;
const DUMP_TIMEOUT_MS = 60_000, INSTALL_TIMEOUT_MS = 5 * 60_000, YAML_ALLOW_BUILDS = /^allowBuilds:(.*)$/u;
const YAML_ALLOW_BUILD_ENTRY = /^[ \t]+(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([^:#\s][^:]*?))[ \t]*:(?:[ \t]+(.*))?$/u, DESKTOP_APP_CLI = /(?:^|\/)Applications\/DeepSeek Harness\.app\/|DeepSeek Harness\.app\//u;
const ERRORS = {
  UPGRADE_BUSY: 'Another upgrade is already running for this Host.', UPGRADE_UNSUPPORTED_PROFILE: 'This profile is not supported for the local upgrade.',
  UPGRADE_PROFILE_UNAVAILABLE: 'The profile directory is unavailable.', UPGRADE_REGISTRY_UNAVAILABLE: 'The npm registry is unavailable.',
  UPGRADE_NPM_FAILED: 'The global DSH installation failed.', UPGRADE_INSTALL_FAILED: 'The plugin install failed.',
  UPGRADE_VALIDATION_FAILED: 'The profile configuration could not be validated.', UPGRADE_BACKUP_FAILED: 'The profile files could not be backed up.',
  UPGRADE_RESTORE_FAILED: 'The profile files could not be restored.', UPGRADE_RUNTIME_UNAVAILABLE: 'The running Host could not be stopped.',
  UPGRADE_PLUGIN_FAILED: 'A plugin could not be installed.',
};
const UPGRADE_CODES = new Set(Object.keys(ERRORS));
const failure = (code) => Object.assign(new Error(ERRORS[code] ?? ERRORS.UPGRADE_INSTALL_FAILED), { code, safe: true });
const safe = (error, fallback = 'UPGRADE_INSTALL_FAILED') => error?.safe === true && typeof error.code === 'string' ? error : failure(fallback);
const safeCode = (error, fallback = 'UPGRADE_INSTALL_FAILED') => error?.safe === true && UPGRADE_CODES.has(error.code) ? error.code : fallback;
const contained = (root, target) => { const relative = path.relative(root, target); return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative)); };
const boundedNames = (identities, transform) => [...new Set((Array.isArray(identities) ? identities : []).map(transform).filter(Boolean))].slice(0, MAX_IGNORED_BUILDS);

/** Package identities pnpm refused to build, keeping only safe bounded names. */
export function parseIgnoredBuilds(text) {
  const match = typeof text === 'string' ? IGNORED_BUILDS.exec(text) : null;
  return match ? boundedNames(match[1].split(','), (raw) => raw.trim() && IGNORED_BUILD_NAME.test(raw.trim()) ? raw.trim() : null) : [];
}

/**
 * allowBuilds keys for pnpm's ignored-build identities. Registry packages are
 * keyed by bare name (`a@1.0.0` and `@scope/b@2.0.0` become `a` and `@scope/b`),
 * because pnpm matches those by package name. Git, file and link dependencies
 * are matched by their full spec (`pkg@file:../x.tgz`, `pkg@https://…#sha`), so
 * their version suffix is part of the key and must stay. Anything that is not a
 * safe identity is dropped.
 */
export const approveBuildNames = (identities) => boundedNames(identities, (identity) => {
  if (typeof identity !== 'string') return null;
  const at = identity.lastIndexOf('@'), name = at > 0 && SEMVER_SUFFIX.test(identity.slice(at + 1)) ? identity.slice(0, at) : identity;
  return IGNORED_BUILD_NAME.test(name) ? name : null;
});

/**
 * Inserts `name: true` entries into the profile's `allowBuilds` map without
 * touching the rest of pnpm-workspace.yaml. Names that already have an entry
 * keep their value: an explicit `false` is the owner's denial, not an omission.
 */
export function applyBuildApprovals(text, names) {
  const source = typeof text === 'string' ? text : '', lines = source.split('\n');
  const header = lines.findIndex((line) => YAML_ALLOW_BUILDS.test(line.replace(/\r$/u, '')));
  const head = header >= 0 ? YAML_ALLOW_BUILDS.exec(lines[header].replace(/\r$/u, '')) : null;
  // Only a bare `allowBuilds:` header can take appended block entries. A
  // flow-style value (`allowBuilds: {…}`, `[]`), an inline scalar or a
  // trailing comment is left untouched: appending would either duplicate the
  // key or produce an invalid block, so the caller reports the packages as
  // pending instead of corrupting the file.
  if (head && (head[1] ?? '').trim()) return { text: source, added: [] };
  let end = header + 1;
  const declared = new Set();
  if (head) for (let cursor = header + 1; cursor < lines.length; cursor += 1) {
    const line = lines[cursor].replace(/\r$/u, '');
    if (!line.trim()) continue;
    if (!/^[ \t]/.test(line)) break;
    end = cursor + 1;
    const match = YAML_ALLOW_BUILD_ENTRY.exec(line);
    if (match) declared.add(match[1] ?? match[2] ?? match[3].trim());
  }
  const added = (Array.isArray(names) ? names : []).filter((name) => !declared.has(name)), entries = added.map((name) => `  ${JSON.stringify(name)}: true`);
  if (!added.length) return { text: source, added: [] };
  if (head) return { text: [...lines.slice(0, end), ...entries, ...lines.slice(end)].join('\n'), added };
  return { text: `${source}${source && !source.endsWith('\n') ? '\n' : ''}allowBuilds:\n${entries.join('\n')}\n`, added };
}

async function collectText(stream, maxBytes) {
  if (!stream) return '';
  const decoder = new StringDecoder('utf8'), chunks = [];
  let bytes = 0;
  for await (const chunk of stream) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.byteLength;
    if (bytes > maxBytes) throw failure('UPGRADE_VALIDATION_FAILED');
    chunks.push(decoder.write(buffer));
  }
  return chunks.join('') + decoder.end();
}

/** `pnpmCommand` from the target profile's `plugin-manager` patch entry. */
export function patchPnpmCommand(patchText) {
  if (typeof patchText !== 'string' || patchText === '') return null;
  const entry = parsePatch(patchText).entries.find((item) => item.id === 'plugin-manager');
  const match = entry && entryConfigLines(entry)?.map((line) => /^ {2,}pnpmCommand:[ \t]*(.+?)[ \t]*$/u.exec(line)).find(Boolean);
  const raw = match?.[1], value = raw && (/^(['"]).*\1$/u.test(raw) ? raw.slice(1, -1) : raw);
  return value && SAFE_COMMAND.test(value) && path.isAbsolute(value) ? value : null;
}

/**
 * The Desktop app ships its own CLI; its DSH version follows the app update, so
 * the local upgrade must not run a global npm install for it.
 */
export function isDesktopCli(executable) {
  if (typeof executable !== 'string' || executable === '') return false;
  const normalized = path.resolve(executable);
  return normalized === '/usr/local/bin/dsh' || DESKTOP_APP_CLI.test(normalized);
}

export function createProfileUpgradeService(options = {}) {
  const { subprocess, profileContext } = options;
  if (!subprocess || typeof subprocess.resolveExecutable !== 'function' || typeof subprocess.spawn !== 'function') throw new TypeError('subprocess must provide resolveExecutable and spawn');
  if (!profileContext || typeof profileContext.home !== 'string' || !path.isAbsolute(profileContext.home)) throw new TypeError('profileContext.home must be an absolute path');
  const fs = options.fs ?? nodeFs, timers = { setTimeout: options.timers?.setTimeout ?? setTimeout, clearTimeout: options.timers?.clearTimeout ?? clearTimeout }, now = options.now ?? Date.now, cliCommand = options.cliCommand ?? 'dsh', npmCommand = options.npmCommand ?? 'npm';
  const graceMs = options.graceMs ?? 8_000, installTimeoutMs = options.installTimeoutMs ?? INSTALL_TIMEOUT_MS, dumpTimeoutMs = options.dumpTimeoutMs ?? DUMP_TIMEOUT_MS, home = profileContext.home, operations = new Map();
  const localGuest = options.localGuest ?? defaultLocalGuest;
  const latestVersions = options.latestVersions ?? createLatestVersionCache({ fetch: options.fetch });
  if (typeof latestVersions?.latest !== 'function') throw new TypeError('latestVersions.latest must be a function');
  const keyOf = ({ profileId, runtimeId = null }) => runtimeId ? `runtime:${runtimeId}` : `current:${profileId}`;
  const latestVersion = async (name) => { try { return await latestVersions.latest(name); } catch { return null; } };
  const resolveLatest = async (names) => Object.fromEntries(await Promise.all(names.map(async (name) => [name, await latestVersion(name)])));

  /** Reads the profile, resolves npm versions and produces the write plan. */
  async function buildPlan(profileId, currentVersion) {
    const inventory = await readProfileInventory({ id: profileId, home, fs });
    if (!inventory.bundles.includes(WEB_BUNDLE)) throw failure('UPGRADE_UNSUPPORTED_PROFILE');
    const executable = await resolveExecutable(cliCommand, 'UPGRADE_PROFILE_UNAVAILABLE'), dshUpgradeAllowed = !isDesktopCli(executable);
    const latestDshVersion = await latestVersion(DSH_PACKAGE), targetVersion = dshUpgradeAllowed && isNewerVersion(latestDshVersion, currentVersion) ? latestDshVersion : null;
    const desktop = profileId === 'web' ? await readProfileInventory({ id: 'desktop', home, fs }).catch(() => null) : null;
    const combineIds = desktop ? await readCombineIds({ id: profileId, dir: inventory.dir, home, subprocess, cliCommand, graceMs, timeoutMs: dumpTimeoutMs }) : null;
    const latest = await resolveLatest(latestDependencyNames({ web: inventory, ...(desktop ? { desktop } : {}), dshVersion: targetVersion }));
    const plan = desktop ? computeAlignPlan({ desktop, web: inventory, combineIds, latest, dshVersion: targetVersion }) : computeSelfPlan({ web: inventory, latest, dshVersion: targetVersion });
    return { inventory, plan, latestDshVersion, targetVersion, dshUpgradeAllowed };
  }

  async function runCapture(argv, { cwd, timeoutMs, code, tolerateIgnoredBuilds = false }) {
    const controller = new AbortController(), timer = timers.setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    let handle;
    try {
      handle = subprocess.spawn({ argv, cwd, stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' }, graceMs, env: { DSH_HOME: home }, signal: controller.signal });
      const [stdout, outcome, stderr] = await Promise.all([collectText(handle.stdout, MAX_COMMAND_TEXT), handle.done, collectText(handle.stderr, MAX_COMMAND_TEXT)]);
      const ignoredBuilds = outcome?.exitCode === 0 ? [] : (tolerateIgnoredBuilds ? parseIgnoredBuilds(`${stdout}\n${stderr}`) : []);
      if (outcome?.exitCode === 0 || ignoredBuilds.length) return { output: '', ignoredBuilds };
      // pnpm exits non-zero only to ask for build-script approval after the
      // install itself finished; the caller validates the result anyway.
      throw failure(code);
    } catch (error) {
      try { handle?.terminate(); } catch { /* already gone */ }
      await Promise.resolve(handle?.waitForExit?.()).catch(() => false);
      throw safe(error, code);
    } finally { timers.clearTimeout(timer); }
  }

  const resolveExecutable = async (command, code) => {
    const executable = await Promise.resolve().then(() => subprocess.resolveExecutable(command, undefined, undefined)).catch(() => null);
    if (typeof executable !== 'string' || !executable) throw failure(code);
    return executable;
  };
  const statOrNull = (filename) => Promise.resolve().then(() => fs.stat(filename)).catch(() => null);

  async function backupFiles(inventory) {
    const root = path.join(inventory.dir, BACKUP_DIRECTORY), stamp = new Date(now()).toISOString().replace(/[:.]/gu, '-');
    if (!contained(inventory.dir, root)) throw failure('UPGRADE_BACKUP_FAILED');
    let backupDir = path.join(root, stamp);
    try {
      await fs.mkdir(root, { recursive: true, mode: 0o700 });
      await fs.chmod(root, 0o700).catch(() => {});
      for (let attempt = 0; ; attempt += 1) try { await fs.mkdir(backupDir, { mode: 0o700 }); break; } catch (error) {
        if (error?.code !== 'EEXIST' || attempt >= 20) throw error;
        backupDir = path.join(root, `${stamp}-${attempt + 1}`);
      }
      await fs.chmod(backupDir, 0o700).catch(() => {});
      const files = [];
      for (const name of BACKUP_FILES) {
        const filename = path.join(inventory.dir, name);
        let content = null;
        try {
          const info = await fs.lstat(filename);
          if (info.isSymbolicLink() || !info.isFile()) throw failure('UPGRADE_BACKUP_FAILED');
          content = await fs.readFile(filename);
        } catch (error) { if (error?.code !== 'ENOENT') throw error; }
        if (content !== null) {
          await fs.writeFile(path.join(backupDir, name), content, { mode: 0o600 });
          await fs.chmod(path.join(backupDir, name), 0o600).catch(() => {});
        }
        files.push({ name, content });
      }
      return { dir: backupDir, files };
    } catch {
      await fs.rm(backupDir, { recursive: true, force: true }).catch(() => {});
      throw failure('UPGRADE_BACKUP_FAILED');
    }
  }

  async function resolvePnpm(inventory) {
    const fromPatch = patchPnpmCommand(inventory.patchText);
    if (fromPatch) return { argv: [fromPatch], source: 'patch' };
    const homeLauncher = path.join(home, '.dsh', 'bin', 'pnpm11'), homeInfo = await statOrNull(homeLauncher);
    if (homeInfo?.isFile() && homeInfo.mode & 0o111) return { argv: [homeLauncher], source: 'home' };
    // Fall through to the app-bundled pnpm.
    const base = path.dirname(process.execPath), candidates = [path.resolve(base, '..', '..', 'pnpm', 'bin', 'pnpm.mjs'), path.resolve(base, '..', 'pnpm', 'bin', 'pnpm.mjs')];
    // The plugin may not be installed next to a resolvable pnpm package.
    try { candidates.push(fileURLToPath(import.meta.resolve('pnpm/bin/pnpm.mjs'))); } catch {}
    // Try the next location.
    for (const candidate of candidates) if ((await statOrNull(candidate))?.isFile()) return { argv: [process.execPath, candidate], source: 'app' };
    throw failure('UPGRADE_INSTALL_FAILED');
  }

  const runPnpm = async (inventory, args) => runCapture([...(await resolvePnpm(inventory)).argv, ...args], { cwd: inventory.dir, timeoutMs: installTimeoutMs, code: 'UPGRADE_INSTALL_FAILED', tolerateIgnoredBuilds: true });

  /**
   * Records pnpm's ignored builds in the profile's `allowBuilds` map and
   * returns the names this call added. When nothing new can be approved (the
   * profile denies the package on purpose, or the name was already written)
   * the caller stops retrying and keeps the pending list for the UI.
   */
  async function approveBuildScripts(inventory, identities) {
    const names = approveBuildNames(identities), filename = path.join(inventory.dir, WORKSPACE_FILE);
    if (!names.length) return [];
    const text = await Promise.resolve().then(() => fs.readFile(filename, 'utf8')).catch((error) => { if (error?.code !== 'ENOENT') throw failure('UPGRADE_INSTALL_FAILED'); return ''; });
    const result = applyBuildApprovals(text, names);
    if (result.added.length) await fs.writeFile(filename, result.text);
    return result.added;
  }

  async function installDsh(version) {
    if (typeof version !== 'string' || !version) throw failure('UPGRADE_NPM_FAILED');
    const npm = await resolveExecutable(npmCommand, 'UPGRADE_NPM_FAILED');
    await runCapture([npm, 'install', '-g', `${DSH_PACKAGE}@${version}`], { cwd: home, timeoutMs: installTimeoutMs, code: 'UPGRADE_NPM_FAILED' });
  }

  const dumpProfile = (inventory) => readCombineIds({ id: inventory.id, dir: inventory.dir, home, subprocess, cliCommand, graceMs, timeoutMs: dumpTimeoutMs });

  async function writeProfileFiles(inventory, plan) {
    const manifest = JSON.parse(JSON.stringify(inventory.manifest));
    const profile = manifest?.dsh && typeof manifest.dsh === 'object' ? manifest.dsh.profile : null;
    if (!profile || typeof profile !== 'object') throw failure('UPGRADE_UNSUPPORTED_PROFILE');
    manifest.dependencies = { ...plan.dependencies };
    profile.bundles = [...plan.bundles];
    await fs.writeFile(path.join(inventory.dir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    if (plan.patchOperations.length) await fs.writeFile(path.join(inventory.dir, 'cordis.patch.yml'), applyPatchOperations(inventory.patchText ?? '', plan.patchOperations));
  }

  async function installProfile(inventory) {
    let installed = await runPnpm(inventory, ['install']);
    for (let round = 0; installed.ignoredBuilds?.length && round < MAX_APPROVAL_ROUNDS; round += 1) {
      if (!(await approveBuildScripts(inventory, installed.ignoredBuilds)).length) break;
      installed = await runPnpm(inventory, ['install']);
    }
    return installed.ignoredBuilds;
  }

  async function installedGuestVersion(inventory) {
    try {
      const manifest = JSON.parse(await fs.readFile(path.join(inventory.dir, 'node_modules', GUEST_PACKAGE, 'package.json'), 'utf8'));
      return normalizeVersion(manifest?.version);
    } catch { return null; }
  }

  async function localGuestSource() {
    if (typeof localGuest !== 'function') return null;
    let source;
    try { source = await localGuest(); } catch { return null; }
    const version = normalizeVersion(source?.version);
    if (!version || typeof source?.dir !== 'string' || !path.isAbsolute(source.dir)) return null;
    return (await statOrNull(path.join(source.dir, 'package.json')))?.isFile() ? { version, dir: source.dir } : null;
  }

  async function materializeGuestSource(source) {
    const root = path.join(home, 'workspace-shell', 'guest-packages'), target = path.join(root, source.version);
    try {
      const cached = JSON.parse(await nodeFs.readFile(path.join(target, 'package.json'), 'utf8'));
      if (normalizeVersion(cached?.version) === source.version) return target;
    } catch { /* Copy the installed package into the versioned cache. */ }
    const staging = path.join(root, `.${source.version}-${process.pid}-${now()}`);
    try {
      await nodeFs.mkdir(root, { recursive: true });
      await nodeFs.rm(staging, { recursive: true, force: true });
      await nodeFs.cp(source.dir, staging, { recursive: true });
      await nodeFs.rm(target, { recursive: true, force: true });
      await nodeFs.rename(staging, target);
      return target;
    } catch {
      await nodeFs.rm(staging, { recursive: true, force: true }).catch(() => {});
      throw failure('UPGRADE_INSTALL_FAILED');
    }
  }

  async function restoreOnFailure(state, journal, inventory) {
    try {
      for (const file of [...journal.files].reverse()) {
        const filename = path.join(inventory.dir, file.name);
        if (file.content === null) await fs.rm(filename, { force: true });
        else await fs.writeFile(filename, file.content);
      }
      if (journal.files.some((file) => file.name === 'pnpm-lock.yaml' && file.content !== null)) await runPnpm(inventory, ['install', '--frozen-lockfile']);
      return false;
    } catch { return (Object.assign(state, { phase: 'failed', error: 'UPGRADE_RESTORE_FAILED' }), true); }
  }

  async function runUpgrade(state, { profileId, dshVersion, stopHost }) {
    let journal = null, inventory = null, wrote = false;
    const advance = (step, action) => { state.step = step; return action(); };
    try {
      const built = await buildPlan(profileId, dshVersion);
      inventory = built.inventory;
      if (!built.targetVersion && !built.plan.pending) return void Object.assign(state, { phase: 'done', noop: true });
      journal = await backupFiles(inventory);
      if (built.targetVersion) await advance('dsh', () => installDsh(built.targetVersion));
      state.step = 'stop';
      if (typeof stopHost === 'function') try { await stopHost(); } catch { throw failure('UPGRADE_RUNTIME_UNAVAILABLE'); }
      wrote = true;
      await advance('write', () => writeProfileFiles(inventory, built.plan));
      await advance('install', async () => { state.ignoredBuilds = await installProfile(inventory); });
      await advance('validate', () => dumpProfile(inventory));
      state.phase = 'done';
    } catch (error) {
      const code = safeCode(error);
      if (wrote && journal && await restoreOnFailure(state, journal, inventory)) return;
      Object.assign(state, { phase: 'failed', error: code });
    }
  }

  /**
   * Opening a local Web Host aligns the machine's DSH version first, then the
   * Guest component version, without applying unrelated Desktop plugins.
   * Files are backed up and restored on failure; only DSH and
   * `dsh-workspace-guest` are changed, and only when they differ.
   */
  async function alignForOpen({ profileId, currentDshVersion = null, localDshVersion = null, onProgress } = {}) {
    profileIdentifier(profileId);
    const report = typeof onProgress === 'function' ? onProgress : () => {};
    const inventory = await readProfileInventory({ id: profileId, home, fs });
    if (!inventory.bundles.includes(WEB_BUNDLE)) throw failure('UPGRADE_UNSUPPORTED_PROFILE');
    const targetDsh = normalizeVersion(localDshVersion), observedDsh = normalizeVersion(currentDshVersion);
    const guest = await localGuestSource();
    report({ phase: 'checking', ...(targetDsh ? { targetVersion: targetDsh } : {}), ...(guest ? { targetGuestVersion: guest.version } : {}) });
    const state = { phase: 'running', step: 'backup', error: null };
    let changedDsh = false, changedGuest = false, journal = null, wrote = false;
    try {
      const executable = await resolveExecutable(cliCommand, 'UPGRADE_PROFILE_UNAVAILABLE');
      if (targetDsh && !isDesktopCli(executable) && observedDsh !== targetDsh) {
        report({ phase: 'installing', fromVersion: observedDsh, toVersion: targetDsh });
        await installDsh(targetDsh);
        changedDsh = true;
      }
      if (guest) {
        const installed = await installedGuestVersion(inventory);
        const declared = typeof inventory.dependencies?.[GUEST_PACKAGE] === 'string';
        const bundled = inventory.bundles.includes(GUEST_PACKAGE);
        if (installed !== guest.version || !declared || !bundled) {
          report({ phase: 'installing_guest', fromVersion: installed, toVersion: guest.version });
          const guestDir = await materializeGuestSource(guest), spec = `file:${guestDir}`;
          journal = await backupFiles(inventory);
          wrote = true;
          const manifest = JSON.parse(JSON.stringify(inventory.manifest));
          const dependencies = manifest.dependencies && typeof manifest.dependencies === 'object' && !Array.isArray(manifest.dependencies) ? { ...manifest.dependencies } : {};
          dependencies[GUEST_PACKAGE] = spec;
          manifest.dependencies = dependencies;
          const profile = manifest.dsh && typeof manifest.dsh === 'object' ? manifest.dsh.profile : null;
          if (!profile || typeof profile !== 'object') throw failure('UPGRADE_UNSUPPORTED_PROFILE');
          const bundles = Array.isArray(profile.bundles) ? [...profile.bundles] : [];
          if (!bundles.includes(GUEST_PACKAGE)) {
            const at = bundles.indexOf(WEB_BUNDLE);
            if (at >= 0) bundles.splice(at + 1, 0, GUEST_PACKAGE); else bundles.push(GUEST_PACKAGE);
          }
          profile.bundles = bundles;
          await fs.writeFile(path.join(inventory.dir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
          await installProfile(inventory);
          await dumpProfile(inventory);
          changedGuest = true;
        }
      }
      return { ok: true, changed: changedDsh || changedGuest, changedDsh, changedGuest, dshVersion: targetDsh ?? observedDsh, guestVersion: guest?.version ?? null };
    } catch (error) {
      const code = safeCode(error, 'UPGRADE_INSTALL_FAILED');
      if (wrote && journal && await restoreOnFailure(state, journal, inventory)) throw failure('UPGRADE_RESTORE_FAILED');
      throw failure(code);
    }
  }

  /** Cached, read-only probe used by the catalog: no writes, no upgrades. */
  async function check({ profileId, dshVersion = null } = {}) {
    profileIdentifier(profileId);
    const latestDshVersion = await latestVersion(DSH_PACKAGE);
    try {
      const built = await buildPlan(profileId, dshVersion);
      return { latestDshVersion: built.latestDshVersion, alignPending: built.plan.pending, dshUpgradeAllowed: built.dshUpgradeAllowed };
    } catch (error) { return { latestDshVersion, alignPending: null, error: safeCode(error, 'UPGRADE_PROFILE_UNAVAILABLE') }; }
  }

  function start({ profileId, runtimeId = null, dshVersion = null, stopHost = null } = {}) {
    profileIdentifier(profileId);
    if (runtimeId !== null && (typeof runtimeId !== 'string' || runtimeId === '')) throw failure('UPGRADE_RUNTIME_UNAVAILABLE');
    for (const [key, value] of operations) if (value.phase === 'running' && (key === keyOf({ profileId, runtimeId }) || value.profileId === profileId)) throw failure('UPGRADE_BUSY');
    const state = { profileId, runtimeId, phase: 'running', step: 'backup', error: null, noop: false, ignoredBuilds: [] };
    operations.set(keyOf({ profileId, runtimeId }), state);
    void runUpgrade(state, { profileId, dshVersion, stopHost }).catch(() => Object.assign(state, { phase: 'failed', error: state.error ?? 'UPGRADE_INSTALL_FAILED' }));
    return { started: true, upgrade: { phase: 'running', step: 'backup' } };
  }

  /**
   * Terminal states are consumed once: a poll observes `done`/`failed` and the
   * next poll no longer sees the operation, matching the design's "clear on
   * the next refresh" contract.
   */
  function state({ profileId, runtimeId = null } = {}) {
    const key = keyOf({ profileId, runtimeId }), value = operations.get(key);
    if (!value) return null;
    if (value.phase === 'running') return { phase: 'running', step: value.step };
    operations.delete(key);
    return Object.assign({ phase: value.phase, step: value.step },
      value.error && { error: value.error }, value.noop && { noop: true },
      Array.isArray(value.ignoredBuilds) && value.ignoredBuilds.length && { ignoredBuilds: [...value.ignoredBuilds] });
  }

  return { check, start, state, alignForOpen };
}

function normalizeVersion(value) {
  if (typeof value !== 'string') return null;
  const match = SEMVER.exec(value.trim());
  return match ? match[1] : null;
}

function defaultLocalGuest() {
  try {
    const manifestPath = localRequire.resolve(`${GUEST_PACKAGE}/package.json`);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    return { version: manifest?.version, dir: path.dirname(manifestPath) };
  } catch { return null; }
}
