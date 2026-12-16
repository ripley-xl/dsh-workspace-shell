import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  ensureGuestDshVersion, interpreterFromCard, normalizeDshVersion, probeGuestDshVersion,
} from '../../../packages/shell/src/host/ssh-remote/guest-hosts.js';
import { readLocalGuestPackage } from '../../../packages/shell/src/host/ssh-remote/local-guest.js';
import { serviceFixture } from './helpers.mjs';

const NODE = '/home/u/.nvm/versions/node/v26.14.0/bin/node';
const DSH = '/home/u/.nvm/versions/node/v26.14.0/bin/dsh';
const PREFIX = '/home/u/.nvm/versions/node/v26.14.0';
const LOCAL = '0.3.0-rc.2';
const OLD = '0.3.0-rc.1';
const OLD_INSTANCE = 'a'.repeat(32);
const NEW_INSTANCE = 'b'.repeat(32);
const GUEST = '0.5.84';
const OLD_GUEST = '0.6.5';

function card(overrides = {}) {
  const now = new Date().toISOString();
  return {
    version: 1, instanceId: OLD_INSTANCE, hostKey: 'profile:web', profile: 'web', pid: 5555, port: 3090,
    url: 'http://127.0.0.1:3090/?token=old-token', startedAt: now, heartbeatAt: now, supervised: false,
    cwd: '/home/u', argv: [NODE, DSH, '--profile', 'web', '--host', '127.0.0.1', '--port', '0', '--no-open'],
    guestVersion: '0.5.84', dshVersion: null, ...overrides,
  };
}

function fakeGuestEnvironment({ initialCards = [], installedVersion = OLD, remoteGuestVersion = null } = {}) {
  const env = {
    cards: initialCards.map((item) => ({ ...item })),
    installedVersion,
    probes: [],
    installs: [],
    kills: [],
    spawns: [],
    guestInstalls: [],
    events: [],
    remoteGuestVersion,
    statusProbes: 0,
    alive: new Set(initialCards.map((item) => item.pid)),
    nextPid: 6666,
    nextInstance: NEW_INSTANCE,
  };
  env.exec = async (request) => {
    const script = String(request.args?.[1] ?? '');
    if (request.command === 'sh' && script.includes('command -v node')) {
      return { code: 0, stdout: `${NODE}\n${DSH}\n`, stderr: '' };
    }
    if (request.command === NODE && request.args?.[0] === DSH && request.args?.[1] === '--version') {
      env.probes.push(env.installedVersion);
      return { code: 0, stdout: `${env.installedVersion}\n`, stderr: '' };
    }
    if (request.command === NODE && request.args?.[0] === '-e') {
      env.statusProbes += 1;
      return { code: 1, stdout: '', stderr: '' };
    }
    if (request.command === 'sh' && script.includes('@deepseek-ai/dsh@')) {
      env.installs.push(script);
      env.events.push('install_dsh');
      const match = /@deepseek-ai\/dsh@(\S+)/u.exec(script);
      if (!match) return { code: 1, stdout: '', stderr: 'bad spec' };
      env.installedVersion = match[1].replaceAll("'", '');
      return { code: 0, stdout: '', stderr: '' };
    }
    if (request.command === 'kill') {
      env.kills.push(request.args?.[1]);
      env.events.push('kill');
      env.alive.delete(Number(request.args?.[1]));
      return { code: 0, stdout: '', stderr: '' };
    }
    if (request.command === 'sh' && script.includes('kill -0')) {
      const pids = [...script.matchAll(/\b(\d{2,7})\b/gu)].map((match) => Number(match[1]));
      return { code: 0, stdout: pids.filter((pid) => env.alive.has(pid)).join('\n') + (pids.some((pid) => env.alive.has(pid)) ? '\n' : ''), stderr: '' };
    }
    if (request.command === 'sh' && script.includes('workspace-hosts')) {
      return { code: 0, stdout: env.cards.map((item) => JSON.stringify(item)).join('\n') + (env.cards.length ? '\n' : ''), stderr: '' };
    }
    if (request.command === 'sh' && (script.includes('setsid') || script.includes('nohup'))) {
      env.spawns.push(script);
      env.events.push('spawn');
      const instanceId = env.nextInstance;
      const pid = env.nextPid;
      env.nextPid += 1;
      env.nextInstance = 'c'.repeat(32);
      const now = new Date().toISOString();
      env.cards = [card({
        instanceId, pid, startedAt: now, heartbeatAt: now,
        url: `http://127.0.0.1:3090/?token=token-${instanceId.slice(0, 1)}`,
        dshVersion: env.installedVersion,
        guestVersion: env.remoteGuestVersion,
        argv: [NODE, DSH, '--profile', 'web', '--host', '127.0.0.1', '--port', '3090', '--no-open'],
      })];
      env.alive.add(pid);
      return { code: 0, stdout: '', stderr: '' };
    }
    if (request.command === 'sh' && script.includes('printf %s "$HOME"')) return { code: 0, stdout: '/home/u', stderr: '' };
    if (request.command === 'mkdir') return { code: 0, stdout: '', stderr: '' };
    if (request.command === 'sh' && script.includes('dsh-workspace-guest/package.json')) {
      return { code: 0, stdout: env.remoteGuestVersion ? JSON.stringify({ name: 'dsh-workspace-guest', version: env.remoteGuestVersion }) : '', stderr: '' };
    }
    if (request.command === 'sh' && script.includes("'plugin'") && script.includes("'add'")) {
      const matchSpec = /'(file:[^']+)'$/u.exec(script);
      const spec = matchSpec ? matchSpec[1] : '';
      env.guestInstalls.push(spec);
      env.events.push('install_guest');
      const match = /dsh-workspace-guest-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\.tgz$/u.exec(spec);
      if (!match) return { code: 1, stdout: '', stderr: '' };
      env.remoteGuestVersion = match[1];
      return { code: 0, stdout: '', stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  return env;
}

async function connectedFixture(t, env, { localVersion = LOCAL, localGuest = null } = {}) {
  const fixture = await serviceFixture({ version: localVersion, ...(localGuest ? { localGuest } : {}) });
  t.after(fixture.close);
  const record = await fixture.store.upsert({ hostAlias: 'p0-test', syncPolicy: { appearance: false } });
  await fixture.service.connect(record.id);
  fixture.service.session(record.id).channel.exec = env.exec;
  const runtime = fixture.service.runtime(record.id);
  return { fixture, record, runtime };
}

function installForward(runtime, port = 3090, localPort = 40_020) {
  const forward = { id: 'guest-forward', state: 'active', localHost: '127.0.0.1', localPort, remoteHost: '127.0.0.1', remotePort: port };
  runtime.portManager = { closed: false, list: () => [forward], add: async () => forward, on() {}, off() {} };
  return forward;
}

test('DSH version helpers normalize exact versions and inspect card interpreters', () => {
  assert.equal(normalizeDshVersion(' v0.3.0-rc.2 '), LOCAL);
  assert.equal(normalizeDshVersion('0.3.0+build.1'), '0.3.0+build.1');
  assert.equal(normalizeDshVersion('latest'), null);
  assert.equal(normalizeDshVersion(null), null);
  assert.deepEqual(interpreterFromCard(card()), { node: NODE, dsh: DSH, version: null, argv: [NODE, DSH] });
  assert.equal(interpreterFromCard(card({ argv: ['node', 'dsh'] })), null);
});

test('ensureGuestDshVersion installs the exact local version into the CLI prefix, reports progress, and verifies it', async () => {
  const env = fakeGuestEnvironment({ installedVersion: OLD });
  const interpreter = { node: NODE, dsh: DSH, version: OLD, argv: [NODE, DSH] };
  const progress = [];
  const result = await ensureGuestDshVersion({ exec: env.exec }, { interpreter, localVersion: `v${LOCAL}` }, { onProgress: (value) => progress.push(value) });
  assert.equal(result.aligned, true);
  assert.equal(result.previousVersion, OLD);
  assert.equal(result.version, LOCAL);
  assert.equal(result.interpreter.version, LOCAL);
  assert.equal(env.installs.length, 1);
  assert.match(env.installs[0], new RegExp(`PATH='${PREFIX}/bin':"\\$PATH"; export PATH; exec npm 'install' '--global' '--prefix' '${PREFIX}' '--no-audit' '--no-fund' '@deepseek-ai/dsh@${LOCAL}'`, 'u'));
  assert.deepEqual(env.probes, [LOCAL]);
  assert.deepEqual(progress, [{ phase: 'installing', fromVersion: OLD, toVersion: LOCAL }]);
});

test('ensureGuestDshVersion removes a newer remote version when the local version differs', async () => {
  const env = fakeGuestEnvironment({ installedVersion: '0.4.0' });
  const interpreter = { node: NODE, dsh: DSH, version: '0.4.0', argv: [NODE, DSH] };
  const result = await ensureGuestDshVersion({ exec: env.exec }, { interpreter, localVersion: LOCAL });
  assert.equal(result.aligned, true);
  assert.equal(result.previousVersion, '0.4.0');
  assert.equal(result.version, LOCAL);
  assert.equal(env.installs.length, 1);
});

test('ensureGuestDshVersion is a no-op when the remote version already matches', async () => {
  const env = fakeGuestEnvironment({ installedVersion: LOCAL });
  const interpreter = { node: NODE, dsh: DSH, version: LOCAL, argv: [NODE, DSH] };
  const result = await ensureGuestDshVersion({ exec: env.exec }, { interpreter, localVersion: LOCAL });
  assert.equal(result.aligned, false);
  assert.equal(result.version, LOCAL);
  assert.equal(env.installs.length, 0);
});

test('ensureGuestDshVersion reports a failed npm install and a version that did not stick', async () => {
  const failing = { async exec(request) {
    if (request.command === 'sh' && String(request.args?.[1] ?? '').includes('@deepseek-ai/dsh@')) return { code: 1, stdout: '', stderr: 'npm failed' };
    return { code: 0, stdout: `${OLD}\n`, stderr: '' };
  } };
  const interpreter = { node: NODE, dsh: DSH, version: OLD, argv: [NODE, DSH] };
  await assert.rejects(ensureGuestDshVersion(failing, { interpreter, localVersion: LOCAL }), (error) => error.code === 'REMOTE_DSH_ALIGN_FAILED');
  const stuck = { async exec(request) {
    if (request.command === NODE && request.args?.[0] === DSH) return { code: 0, stdout: `${OLD}\n`, stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  } };
  await assert.rejects(ensureGuestDshVersion(stuck, { interpreter, localVersion: LOCAL }), (error) => error.code === 'REMOTE_DSH_ALIGN_FAILED');
});

test('probeGuestDshVersion is defensive about remote replies', async () => {
  assert.equal(await probeGuestDshVersion({ async exec() { return { code: 1, stdout: '' }; } }, { node: NODE, dsh: DSH }), null);
  assert.equal(await probeGuestDshVersion({ async exec() { return { code: 0, stdout: 'garbage\n' }; } }, { node: NODE, dsh: DSH }), null);
});

test('opening a profile starts a new Host with the local DSH version and reports each step', async (t) => {
  const env = fakeGuestEnvironment({ installedVersion: OLD });
  const { fixture, record, runtime } = await connectedFixture(t, env);
  installForward(runtime);
  const progress = [];
  const opened = await fixture.service.webOpen(record.id, { profileId: 'web', onProgress: (value) => progress.push(value) });
  assert.equal(opened.guest, true);
  assert.equal(opened.url, 'http://127.0.0.1:40020/?token=token-b');
  assert.equal(env.installs.length, 1);
  assert.equal(env.spawns.length, 1);
  assert.match(env.spawns[0], new RegExp(`'${NODE}' '${DSH}' '--profile' 'web'`, 'u'));
  assert.equal(env.cards[0].dshVersion, LOCAL);
  assert.deepEqual(progress, [
    { phase: 'checking', targetVersion: LOCAL },
    { phase: 'installing', fromVersion: OLD, toVersion: LOCAL },
    { phase: 'starting', version: LOCAL },
    { phase: 'opening', version: LOCAL },
  ]);
});

test('opening a profile leaves an already aligned new Host untouched and reports progress', async (t) => {
  const env = fakeGuestEnvironment({ installedVersion: LOCAL });
  const { fixture, record, runtime } = await connectedFixture(t, env);
  installForward(runtime);
  const progress = [];
  const opened = await fixture.service.webOpen(record.id, { profileId: 'web', onProgress: (value) => progress.push(value) });
  assert.equal(opened.url, 'http://127.0.0.1:40020/?token=token-b');
  assert.equal(env.installs.length, 0);
  assert.equal(env.spawns.length, 1);
  assert.deepEqual(progress.map((item) => item.phase), ['checking', 'starting', 'opening']);
});

test('opening an existing Host aligns its CLI and restarts it directly with progress', async (t) => {
  const env = fakeGuestEnvironment({ initialCards: [card()], installedVersion: OLD });
  const { fixture, record, runtime } = await connectedFixture(t, env);
  installForward(runtime);
  const progress = [];
  const opened = await fixture.service.webOpen(record.id, { profileId: 'web', onProgress: (value) => progress.push(value) });
  assert.equal(opened.instanceId, NEW_INSTANCE);
  assert.equal(opened.url, 'http://127.0.0.1:40020/?token=token-b');
  assert.equal(env.installs.length, 1);
  assert.deepEqual(env.kills, ['5555']);
  assert.equal(env.spawns.length, 1);
  assert.equal(env.cards[0].dshVersion, LOCAL);
  assert.deepEqual(progress, [
    { phase: 'checking', targetVersion: LOCAL },
    { phase: 'installing', fromVersion: OLD, toVersion: LOCAL },
    { phase: 'restarting', fromVersion: OLD, toVersion: LOCAL },
    { phase: 'opening', version: LOCAL },
  ]);
});

test('opening a mismatched Host restarts it directly without checking active tasks', async (t) => {
  const env = fakeGuestEnvironment({ initialCards: [card()], installedVersion: OLD });
  const { fixture, record, runtime } = await connectedFixture(t, env);
  installForward(runtime);
  const progress = [];
  const opened = await fixture.service.webOpen(record.id, { profileId: 'web', onProgress: (value) => progress.push(value) });
  assert.equal(opened.instanceId, NEW_INSTANCE);
  assert.deepEqual(env.kills, ['5555']);
  assert.equal(env.installs.length, 1);
  assert.equal(env.spawns.length, 1);
  assert.equal(env.statusProbes, 0);
  assert.equal(progress.some((item) => item.phase === 'restarting'), true);
});

test('a Host that reports its old version restarts even when the CLI was already upgraded', async (t) => {
  const env = fakeGuestEnvironment({ initialCards: [card({ dshVersion: OLD })], installedVersion: LOCAL });
  const { fixture, record, runtime } = await connectedFixture(t, env);
  installForward(runtime);
  const progress = [];
  const opened = await fixture.service.webOpen(record.id, { profileId: 'web', onProgress: (value) => progress.push(value) });
  assert.equal(opened.instanceId, NEW_INSTANCE);
  assert.equal(env.installs.length, 0);
  assert.equal(env.kills.length, 1);
  assert.equal(env.spawns.length, 1);
  assert.deepEqual(progress.map((item) => item.phase), ['checking', 'restarting', 'opening']);
});

test('attaching a discovered Host aligns its DSH version and reports progress before exposing a URL', async (t) => {
  const env = fakeGuestEnvironment({ initialCards: [card()], installedVersion: OLD });
  const { fixture, record, runtime } = await connectedFixture(t, env);
  installForward(runtime);
  const progress = [];
  const attached = await fixture.service.attachDiscovered(record.id, { instanceId: OLD_INSTANCE, onProgress: (value) => progress.push(value) });
  assert.equal(attached.instanceId, NEW_INSTANCE);
  assert.equal(attached.url, 'http://127.0.0.1:40020/?token=token-b');
  assert.equal(env.installs.length, 1);
  assert.equal(env.spawns.length, 1);
  assert.deepEqual(progress.map((item) => item.phase), ['checking', 'installing', 'restarting', 'opening']);
});

test('a running Host with a matching version is adopted without a restart and reports progress', async (t) => {
  const env = fakeGuestEnvironment({ initialCards: [card()], installedVersion: LOCAL });
  const { fixture, record, runtime } = await connectedFixture(t, env);
  installForward(runtime);
  const progress = [];
  const opened = await fixture.service.webOpen(record.id, { profileId: 'web', onProgress: (value) => progress.push(value) });
  assert.equal(opened.instanceId, OLD_INSTANCE);
  assert.equal(opened.url, 'http://127.0.0.1:40020/?token=old-token');
  assert.equal(env.installs.length, 0);
  assert.equal(env.kills.length, 0);
  assert.deepEqual(progress, [{ phase: 'checking', targetVersion: LOCAL }, { phase: 'opening', version: LOCAL }]);
});

function localGuestArchive(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'guest-align-test-'));
  const archive = path.join(dir, `dsh-workspace-guest-${GUEST}.tgz`);
  writeFileSync(archive, 'guest archive');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { version: GUEST, archive, dir: null };
}

test('opening a remote Host aligns DSH first, then the Guest component, then restarts once', async (t) => {
  const env = fakeGuestEnvironment({ initialCards: [card({ guestVersion: OLD_GUEST })], installedVersion: OLD, remoteGuestVersion: OLD_GUEST });
  const guest = localGuestArchive(t);
  const { fixture, record, runtime } = await connectedFixture(t, env, { localGuest: () => guest });
  installForward(runtime);
  const progress = [];
  const opened = await fixture.service.webOpen(record.id, { profileId: 'web', onProgress: (value) => progress.push(value) });
  assert.equal(opened.instanceId, NEW_INSTANCE);
  assert.equal(env.installs.length, 1);
  assert.equal(env.guestInstalls.length, 1);
  assert.equal(env.guestInstalls[0], `file:/home/u/.dsh/workspace-shell/guest-packages/dsh-workspace-guest-${GUEST}.tgz`);
  assert.equal(fixture.state.uploads.length, 1);
  assert.equal(fixture.state.uploads[0].remote, `/home/u/.dsh/workspace-shell/guest-packages/dsh-workspace-guest-${GUEST}.tgz`);
  assert.deepEqual(env.events, ['install_dsh', 'install_guest', 'kill', 'spawn']);
  assert.equal(env.kills.length, 1);
  assert.equal(env.spawns.length, 1);
  assert.equal(env.cards[0].dshVersion, LOCAL);
  assert.equal(env.cards[0].guestVersion, GUEST);
  assert.deepEqual(progress, [
    { phase: 'checking', targetVersion: LOCAL, targetGuestVersion: GUEST },
    { phase: 'installing', fromVersion: OLD, toVersion: LOCAL },
    { phase: 'installing_guest', fromVersion: OLD_GUEST, toVersion: GUEST },
    { phase: 'restarting', fromVersion: OLD, toVersion: LOCAL, guestVersion: GUEST },
    { phase: 'opening', version: LOCAL, guestVersion: GUEST },
  ]);
});

test('a new remote Host with an old Guest aligns both packages before starting once', async (t) => {
  const env = fakeGuestEnvironment({ installedVersion: OLD, remoteGuestVersion: OLD_GUEST });
  const guest = localGuestArchive(t);
  const { fixture, record, runtime } = await connectedFixture(t, env, { localGuest: () => guest });
  installForward(runtime);
  const progress = [];
  const opened = await fixture.service.webOpen(record.id, { profileId: 'web', onProgress: (value) => progress.push(value) });
  assert.equal(opened.instanceId, NEW_INSTANCE);
  assert.deepEqual(env.events, ['install_dsh', 'install_guest', 'spawn']);
  assert.equal(env.spawns.length, 1);
  assert.deepEqual(progress.map((item) => item.phase), ['checking', 'installing', 'installing_guest', 'starting', 'opening']);
  assert.equal(progress[3].version, LOCAL);
  assert.equal(progress[3].guestVersion, GUEST);
});

test('with DSH already aligned only the old remote Guest is updated before restart', async (t) => {
  const env = fakeGuestEnvironment({ initialCards: [card({ guestVersion: OLD_GUEST, dshVersion: LOCAL })], installedVersion: LOCAL, remoteGuestVersion: OLD_GUEST });
  const guest = localGuestArchive(t);
  const { fixture, record, runtime } = await connectedFixture(t, env, { localGuest: () => guest });
  installForward(runtime);
  const progress = [];
  const opened = await fixture.service.webOpen(record.id, { profileId: 'web', onProgress: (value) => progress.push(value) });
  assert.equal(opened.instanceId, NEW_INSTANCE);
  assert.equal(env.installs.length, 0);
  assert.equal(env.guestInstalls.length, 1);
  assert.deepEqual(env.events, ['install_guest', 'kill', 'spawn']);
  assert.deepEqual(progress.map((item) => item.phase), ['checking', 'installing_guest', 'restarting', 'opening']);
  assert.equal(progress[0].targetVersion, LOCAL);
  assert.equal(progress[0].targetGuestVersion, GUEST);
});

test('local guest package discovery reads the installed workspace guest version', () => {
  const source = readLocalGuestPackage();
  assert.equal(typeof source?.version, 'string');
  assert.equal(typeof source?.dir, 'string');
  assert.ok(source.version);
});
