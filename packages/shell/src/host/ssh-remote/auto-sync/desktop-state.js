// Reads Desktop's managed state. Secret values are separated from the public
// state and never persisted by the sync store.

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

import { getLogger } from '../../logging.js';

const log = getLogger('ssh-remote.auto-sync.desktop-state');
const PROFILE = 'desktop';
const TARGET_PROFILE = 'web';
// Plugins without locale metadata (or with English-only metadata) still get a
// readable Chinese title in the Desktop sync list. Brand names stay recognizable.
const PLUGIN_TITLE_OVERRIDES = Object.freeze({
  'dsh-workspace-guest': { zh: '远端工作区 Guest', en: 'Remote Workspace Guest' },
  'dsh-codex-cua': { zh: 'Computer Use 桌面操作', en: 'Computer Use' },
  'dsh-pet': { zh: '桌面宠物', en: 'Desktop Pet' },
  '@local/dsh-preset-whale-maid': { zh: '鲸鱼女仆预设', en: 'Whale Maid Preset' },
  '@nonamelego/dsh-catppuccin': { zh: 'Catppuccin 主题', en: 'Catppuccin Theme' },
  'dsh-kimi-subscription': { zh: 'Kimi 订阅', en: 'Kimi Subscription' },
  'ds-harness-remote': { zh: 'DS Harness 远程', en: 'DS Harness Remote' },
  'dsh-opencode-go': { zh: 'OpenCode Go', en: 'OpenCode Go' },
});

function cleanTitle(value) {
  if (typeof value !== 'string') return null;
  const text = value.replace(/\s+/gu, ' ').trim();
  return text && text.length <= 160 ? text : null;
}

/**
 * Reads display titles from each installed Desktop package's locale metadata.
 * Missing or malformed files fall back to curated known names or the package
 * name, so the sync list never depends on a single plugin's locale layout.
 */
export async function readPluginTitles({ home, names = [], fsImpl = fs } = {}) {
  const modules = typeof home === 'string' && path.isAbsolute(home)
    ? path.join(home, 'profiles', PROFILE, 'node_modules') : null;
  const result = {};
  await Promise.all([...new Set(names)].map(async (name) => {
    if (typeof name !== 'string' || !name || name.includes('\0')) return;
    const override = PLUGIN_TITLE_OVERRIDES[name];
    let zh = null, en = null;
    if (modules) {
      for (const [locale, assign] of [['zh', (value) => { zh = value; }], ['en', (value) => { en = value; }]]) {
        try {
          const file = path.join(modules, ...name.split('/'), 'locale', `${locale}.json`);
          const parsed = JSON.parse(await fsImpl.readFile(file, 'utf8'));
          const title = cleanTitle(parsed?.meta?.title);
          if (title) assign(title);
        } catch (cause) {
          log.debug('plugin locale metadata is unavailable', {
            event: 'auto-sync.plugin-title.failed', plugin: name, locale, error: cause,
          });
        }
      }
    }
    result[name] = Object.freeze({
      zh: override?.zh ?? zh ?? en ?? name,
      en: override?.en ?? en ?? zh ?? name,
    });
  }));
  return result;
}

function digest(value) {
  return createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
}

/** Names in the managed local credentials document; values are never read here. */
export function credentialRefNames(text) {
  const names = [];
  const lines = String(text ?? '').split(/\r?\n/u);
  let inRefs = false;
  for (const line of lines) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    if (!/^\s/u.test(line)) {
      inRefs = /^refs\s*:\s*$/u.test(line);
      continue;
    }
    if (!inRefs) continue;
    const match = /^  ([A-Za-z_][A-Za-z0-9_]*|['"][A-Za-z_][A-Za-z0-9_]*['"])\s*:/u.exec(line);
    if (match) names.push(match[1].replace(/^['"]|['"]$/gu, ''));
  }
  return [...new Set(names)];
}

export async function readDesktopState({ home, credentials = null, fsImpl = fs, extraOwners = {} } = {}) {
  if (typeof home !== 'string' || !path.isAbsolute(home)) throw new TypeError('Desktop state needs an absolute DSH home.');
  const profileDir = path.join(home, 'profiles', PROFILE);
  let manifest = {};
  try {
    manifest = JSON.parse(await fsImpl.readFile(path.join(profileDir, 'package.json'), 'utf8'));
  } catch (cause) {
    if (cause?.code !== 'ENOENT') {
      log.warn('failed to read local Desktop profile manifest', {
        event: 'auto-sync.desktop-manifest.failed', error: cause,
      });
    }
    manifest = {};
  }
  const dependencies = manifest?.dependencies && typeof manifest.dependencies === 'object' && !Array.isArray(manifest.dependencies)
    ? { ...manifest.dependencies } : {};
  const bundles = Array.isArray(manifest?.dsh?.profile?.bundles) ? [...manifest.dsh.profile.bundles] : [];
  let patchText = '';
  try {
    patchText = await fsImpl.readFile(path.join(profileDir, 'cordis.patch.yml'), 'utf8');
  } catch (cause) {
    if (cause?.code !== 'ENOENT') {
      log.warn('failed to read local Desktop profile patch', {
        event: 'auto-sync.desktop-patch.failed', error: cause,
      });
    }
    patchText = '';
  }
  // Plugin-private preference files are not part of the DSH Config contract
  // and are intentionally not collected for synchronization.
  const preferences = [];
  const knownPlugins = Object.keys(dependencies).sort();

  let refNames = [];
  try {
    refNames = credentialRefNames(await fsImpl.readFile(path.join(home, '.credentials.yaml'), 'utf8'));
  } catch (cause) {
    if (cause?.code !== 'ENOENT') {
      log.warn('failed to read local credentials reference list', {
        event: 'auto-sync.credential-refs.failed', error: cause,
      });
    }
    refNames = [];
  }
  const secrets = {};
  if (credentials && typeof credentials.resolve === 'function') {
    for (const ref of refNames) {
      try {
        const resolved = await credentials.resolve(ref);
        if (resolved && typeof resolved.value === 'string' && resolved.value.length > 0) secrets[ref] = resolved.value;
      } catch (cause) {
        log.warn('failed to resolve a credential for auto-sync', {
          event: 'auto-sync.credential-resolve.failed', ref, error: cause,
        });
      }
    }
  }
  const publicState = { dependencies, bundles, patchText, preferences, owners: { ...extraOwners }, knownPlugins };
  const publicFingerprint = digest(publicState);
  const credentialFingerprint = digest(Object.entries(secrets).sort(([a], [b]) => a.localeCompare(b)));
  return { ...publicState, credentials: secrets, credentialRefs: Object.keys(secrets), publicFingerprint, credentialFingerprint, fingerprint: digest({ publicFingerprint, credentialFingerprint }) };
}

export function credentialOwner(owners, ref) {
  if (!owners || typeof owners !== 'object') return null;
  return typeof owners[ref] === 'string' ? owners[ref] : null;
}

export { digest };
