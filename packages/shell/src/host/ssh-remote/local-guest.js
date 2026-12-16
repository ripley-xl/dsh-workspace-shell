// Locates the Guest component installed next to this Shell and, when its
// recorded release tarball is gone, repacks the installed package on demand.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const ARCHIVE = /\.(?:tgz|tar\.gz)$/u;

/** Returns { version, dir, archive } for the locally installed Guest package. */
export function readLocalGuestPackage() {
  let manifestPath;
  try { manifestPath = require.resolve('dsh-workspace-guest/package.json'); } catch { return null; }
  let manifest;
  try { manifest = JSON.parse(readFileSync(manifestPath, 'utf8')); } catch { return null; }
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
  } catch { /* Fall back to packing the installed directory. */ }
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
  } catch {
    cleanup();
    return null;
  }
}
