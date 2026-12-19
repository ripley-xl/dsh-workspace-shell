// Locates the Guest component installed next to this Shell and, when its
// recorded release tarball is gone, repacks the installed package on demand.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { getLogger } from '../logging.js';

const require = createRequire(import.meta.url);
const ARCHIVE = /\.(?:tgz|tar\.gz)$/u;
const log = getLogger('ssh-remote.local-guest');

/** Returns { version, dir, archive } for the locally installed Guest package. */
export function readLocalGuestPackage() {
  let manifestPath;
  try { manifestPath = require.resolve('dsh-workspace-guest/package.json'); } catch (cause) {
    log.debug('local Guest package is not installed', { event: 'local-guest.resolve.failed', error: cause });
    return null;
  }
  let manifest;
  try { manifest = JSON.parse(readFileSync(manifestPath, 'utf8')); } catch (cause) {
    log.error('local Guest package manifest is unreadable', {
      event: 'local-guest.manifest.failed', manifestPath, error: cause,
    });
    return null;
  }
  if (typeof manifest?.version !== 'string' || !manifest.version) return null;
  const dir = path.dirname(manifestPath);
  let archive = null;
  try {
    const shell = JSON.parse(readFileSync(require.resolve('dsh-workspace-shell/package.json'), 'utf8'));
    const spec = shell?.dependencies?.['dsh-workspace-guest'];
    if (typeof spec === 'string' && spec.startsWith('file:')) {
      const candidate = spec.slice(5);
      if (path.isAbsolute(candidate) && ARCHIVE.test(candidate) && existsSync(candidate)) archive = candidate;
    }
  } catch (cause) {
    log.debug('local Shell manifest could not provide the Guest archive path', {
      event: 'local-guest.archive-lookup.failed', error: cause,
    });
  }
  return { version: manifest.version, dir, archive };
}

/**
 * Returns a readable tarball for one local Guest source. A temporary archive
 * carries its own cleanup callback; an existing release tarball is reused.
 */
export function prepareLocalGuestArchive(source) {
  if (typeof source?.version !== 'string' || !source.version) return null;
  if (typeof source.archive === 'string' && existsSync(source.archive)) {
    return { version: source.version, archive: source.archive, cleanup() {} };
  }
  if (typeof source.dir !== 'string' || !existsSync(path.join(source.dir, 'package.json'))) return null;
  const staging = mkdtempSync(path.join(tmpdir(), 'dsh-guest-pack-'));
  const cleanup = () => { try { rmSync(staging, { recursive: true, force: true }); } catch {} };
  try {
    execFileSync('npm', ['pack', '--silent', '--pack-destination', staging], { cwd: source.dir, stdio: ['ignore', 'pipe', 'pipe'] });
    const packed = readdirSync(staging).find((name) => ARCHIVE.test(name));
    if (!packed) { cleanup(); return null; }
    return { version: source.version, archive: path.join(staging, packed), cleanup };
  } catch (cause) {
    log.warn('failed to pack local Guest package', {
      event: 'local-guest.pack.failed', version: source.version, dir: source.dir, error: cause,
    });
    cleanup();
    return null;
  }
}
