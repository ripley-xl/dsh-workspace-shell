import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { serviceFixture, waitFor } from './helpers.mjs';

const INSTANCE = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';

function card(overrides = {}) {
  return {
    version: 1,
    instanceId: INSTANCE,
    hostKey: 'profile:web',
    profile: 'web',
    pid: 4321,
    port: 3080,
    url: 'http://127.0.0.1:3080/?token=secret-token',
    startedAt: new Date('2026-11-10T00:00:00.000Z').toISOString(),
    heartbeatAt: new Date('2026-11-10T00:00:00.000Z').toISOString(),
    supervised: false,
    cwd: '/home/test',
    argv: ['node', 'dsh'],
    guestVersion: '0.6.1',
    ...overrides,
  };
}

function targetStateJson(overrides = {}) {
  return JSON.stringify({
    manifest: { name: 'dsh-profile-web', dependencies: {}, dsh: { profile: { bundles: ['@deepseek-ai/dsh-web-app'] } } },
    patchText: '', credentials: {}, credentialRefs: [], ...overrides,
  });
}

/** Connects a fixture host and makes its SSH channel answer with card output. */
async function connectedFixture(t, output, { alive = true } = {}) {
  const fixture = await serviceFixture();
  t.after(fixture.close);
  const record = await fixture.store.upsert({ hostAlias: 'p0-test', syncPolicy: { appearance: false } });
  await fixture.service.connect(record.id);
  const session = fixture.service.session(record.id);
  session.channel.exec = async (request) => {
    fixture.state.execs.push(request);
    // The discovery reads cards, then asks which pids are alive.
    if (request.command === 'sh' && String(request.args?.[1] ?? '').includes('kill -0')) {
      if (!alive) return { code: 0, stdout: '', stderr: '' };
      const pids = [...String(request.args[1]).matchAll(/\b(\d{2,7})\b/gu)].map((match) => match[1]);
      return { code: 0, stdout: pids.join('\n') + '\n', stderr: '' };
    }
    return { code: 0, stdout: typeof output === 'function' ? output(request) : output, stderr: '' };
  };
  return { fixture, record };
}

test('discovered hosts are the ones without a profile row and carry no token', async (t) => {
  const older = card({
    instanceId: 'b'.repeat(32), pid: 4343, port: 3081,
    startedAt: '2026-11-10T00:00:00.000Z', heartbeatAt: '2026-11-10T00:00:00.000Z',
  });
  const newest = card({ startedAt: '2026-11-10T01:00:00.000Z', heartbeatAt: '2026-11-10T01:00:00.000Z' });
  const { fixture, record } = await connectedFixture(t, [older, newest].map((item) => JSON.stringify(item)).join('\n') + '\n');
  const listed = await fixture.service.discoveredHosts(record.id);
  assert.equal(listed.ok, true);
  // The newest live card is already the profile row; only the older one is
  // "another Host" on this machine.
  assert.deepEqual(listed.hosts.map((host) => host.instanceId), ['b'.repeat(32)]);
  assert.equal(JSON.stringify(listed).includes('secret-token'), false, 'the authenticated URL never leaves the host');
  const reads = fixture.state.execs.filter((request) => String(request.args?.[1] ?? '').includes('workspace-hosts'));
  assert.equal(reads.length >= 1, true);
  assert.equal(fixture.state.execs.some((request) => String(request.args?.[1] ?? '').includes('kill -0')), true);
});

test('attaching a discovered Host reuses an active forward and rewrites the URL', async (t) => {
  const { fixture, record } = await connectedFixture(t, JSON.stringify(card()));
  const runtime = fixture.service.runtime(record.id);
  const forward = { id: 'forward-1', state: 'active', localHost: '127.0.0.1', localPort: 40_001, remoteHost: '127.0.0.1', remotePort: 3080 };
  runtime.portManager = { closed: false, list: () => [forward], add: async () => forward, on() {}, off() {} };
  const attached = await fixture.service.attachDiscovered(record.id, { instanceId: INSTANCE });
  assert.equal(attached.instanceId, INSTANCE);
  assert.equal(attached.profileId, 'web');
  assert.equal(attached.url, 'http://127.0.0.1:40001/?token=secret-token');
});

test('attach refuses an unknown card and one this manager already owns', async (t) => {
  const { fixture, record } = await connectedFixture(t, JSON.stringify(card()));
  await assert.rejects(
    fixture.service.attachDiscovered(record.id, { instanceId: 'f'.repeat(32) }),
    (error) => error.code === 'REMOTE_INSTANCE_UNAVAILABLE',
  );
  // Controller instance ids are UUIDs, never the 32-hex shape of a Host card.
  await assert.rejects(
    fixture.service.attachDiscovered(record.id, { instanceId: 'instance-1' }),
    (error) => error.code === 'INVALID_REQUEST',
  );
});

test('discovery requires a connected host', async (t) => {
  const fixture = await serviceFixture();
  t.after(fixture.close);
  const record = await fixture.store.upsert({ hostAlias: 'p0-test' });
  await assert.rejects(fixture.service.discoveredHosts(record.id), (error) => error.code === 'HOST_NOT_CONNECTED');
});

test('a supervised card is not offered as another Host', async (t) => {
  const { fixture, record } = await connectedFixture(t, JSON.stringify(card({ supervised: true })));
  const listed = await fixture.service.discoveredHosts(record.id);
  assert.deepEqual(listed.hosts, []);
  assert.ok(listed.skipped.some((item) => item.code === 'HOST_CARD_SUPERVISED'));
});

test('a card whose process is gone is not listed and cannot be attached', async (t) => {
  const { fixture, record } = await connectedFixture(t, JSON.stringify(card()), { alive: false });
  const listed = await fixture.service.discoveredHosts(record.id);
  assert.deepEqual(listed.hosts, []);
  await assert.rejects(
    fixture.service.attachDiscovered(record.id, { instanceId: INSTANCE }),
    (error) => error.code === 'REMOTE_INSTANCE_UNAVAILABLE',
  );
});

/** A channel that models one Host being killed and (optionally) respawned. */
async function lifecycleFixture(t, { respawn = false } = {}) {
  const fixture = await serviceFixture();
  t.after(fixture.close);
  const record = await fixture.store.upsert({ hostAlias: 'p0-test', syncPolicy: { appearance: false } });
  await fixture.service.connect(record.id);
  const session = fixture.service.session(record.id);
  const state = { alive: true, spawned: false, card: card() };
  session.channel.exec = async (request) => {
    fixture.state.execs.push(request);
    const script = String(request.args?.[1] ?? '');
    if (request.command === 'sh' && script.includes('kill -0')) {
      return { code: 0, stdout: state.alive ? `${state.card.pid}\n` : '', stderr: '' };
    }
    if (request.command === 'kill') {
      state.alive = false;
      return { code: 0, stdout: '', stderr: '' };
    }
    if (request.command === 'sh' && script.includes('nohup')) {
      state.spawned = true;
      if (respawn) { state.alive = true; state.card = card({ instanceId: 'b'.repeat(32), pid: 9876, port: 3081 }); }
      return { code: 0, stdout: '', stderr: '' };
    }
    if (request.command === 'sh' && script.includes('workspace-hosts')) {
      const payload = state.alive ? JSON.stringify(state.card) : '';
      return { code: 0, stdout: payload ? `${payload}\n` : '', stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  return { fixture, record, state };
}

test('stop signals the process and confirms it is gone', async (t) => {
  const { fixture, record, state } = await lifecycleFixture(t);
  const result = await fixture.service.stopDiscovered(record.id, { instanceId: INSTANCE });
  assert.equal(result.stopped, true);
  assert.equal(result.instanceId, INSTANCE);
  assert.equal(state.alive, false);
  const kills = fixture.state.execs.filter((request) => request.command === 'kill');
  assert.deepEqual(kills.map((request) => request.args[0]), ['-TERM']);
});

test('restart replays the card command line and waits for the new card', async (t) => {
  const { fixture, record, state } = await lifecycleFixture(t, { respawn: true });
  const result = await fixture.service.restartDiscovered(record.id, { instanceId: INSTANCE });
  assert.equal(result.ok, true);
  assert.equal(result.previousInstanceId, INSTANCE);
  assert.equal(result.instanceId, 'b'.repeat(32));
  assert.equal(state.spawned, true);
  const respawn = fixture.state.execs.find((request) => String(request.args?.[1] ?? '').includes('nohup'));
  assert.match(respawn.args[1], /cd '\/home\/test'/u);
  assert.match(respawn.args[1], /'dsh'/u);
  // The card served port 3080; the replay pins that port so tabs and forwards survive.
  assert.match(respawn.args[1], /'--port' '3080'/u);
});

test('stop and restart refuse supervised or dead cards', async (t) => {
  const { fixture, record, state } = await lifecycleFixture(t);
  state.alive = false;
  await assert.rejects(
    fixture.service.stopDiscovered(record.id, { instanceId: INSTANCE }),
    (error) => error.code === 'REMOTE_INSTANCE_UNAVAILABLE',
  );
  state.alive = true;
  state.card = card({ supervised: true });
  await assert.rejects(
    fixture.service.restartDiscovered(record.id, { instanceId: INSTANCE }),
    (error) => error.code === 'REMOTE_INSTANCE_UNAVAILABLE',
  );
});

test('sync installs missing plugins, aligns configuration and restarts the Host', async (t) => {
  const localHome = (await import('node:fs')).mkdtempSync((await import('node:path')).join((await import('node:os')).tmpdir(), 'sync-home-'));
  const fsMod = await import('node:fs');
  fsMod.mkdirSync((await import('node:path')).join(localHome, 'profiles', 'web'), { recursive: true });
  // The Desktop patch is the sync source; the same-name profile is not read.
  const profilesDir = (await import('node:path')).join(localHome, 'profiles', 'desktop');
  fsMod.mkdirSync(profilesDir, { recursive: true });
  fsMod.writeFileSync((await import('node:path')).join(profilesDir, 'cordis.patch.yml'), '- id: local-only-entry\n  name: demo\n');
  fsMod.writeFileSync((await import('node:path')).join(profilesDir, 'package.json'), JSON.stringify({ dependencies: { 'dsh-missing': '1.0.0' }, dsh: { profile: { bundles: ['@deepseek-ai/dsh-web-app', 'dsh-missing'] } } }));
  t.after(() => fsMod.rmSync(localHome, { recursive: true, force: true }));
  const fixture = await serviceFixture();
  t.after(fixture.close);
  fixture.service.localHome = () => localHome;
  fixture.service.configSchemas = { 'local-only-entry': { type: 'object', meta: {}, dict: {} } };
  const record = await fixture.store.upsert({ hostAlias: 'p0-test', syncPolicy: { appearance: false } });
  await fixture.service.connect(record.id);
  const session = fixture.service.session(record.id);
  const state = { alive: true, card: card(), installs: [], uploaded: 0 };
  session.channel.upload = async () => { state.uploaded += 1; };
  session.channel.exec = async (request) => {
    fixture.state.execs.push(request);
    const script = String(request.args?.[1] ?? '');
    if (request.command === 'node' && request.args?.[0] === '-e' && String(request.args?.[1] ?? '').includes('process.stdout.write(JSON.stringify(out))')) {
      return { code: 0, stdout: targetStateJson({ patchText: '- id: remote-entry\n  name: other\n' }), stderr: '' };
    }
    if (request.command === 'sh' && script.includes('kill -0')) return { code: 0, stdout: state.alive ? `${state.card.pid}\n` : '', stderr: '' };
    if (request.command === 'kill') { state.alive = false; return { code: 0, stdout: '', stderr: '' }; }
    if (request.command === 'sh' && script.includes('profiles/web/package.json')) return { code: 0, stdout: JSON.stringify({ dependencies: {} }), stderr: '' };
    if (request.command === 'sh' && script.includes('nohup')) {
      state.alive = true;
      state.card = card({ instanceId: 'b'.repeat(32), pid: 9876, port: 3081 });
      return { code: 0, stdout: '', stderr: '' };
    }
    if (request.command === 'sh' && script.includes('workspace-hosts')) {
      return { code: 0, stdout: state.alive ? `${JSON.stringify(state.card)}\n` : '', stderr: '' };
    }
    if (request.command === 'sh' && script.includes("'plugin' '--profile'")) {
      // The install runs in a login shell so `dsh plugin` can find pnpm.
      state.installs.push(script);
      return { code: 0, stdout: 'installed\n', stderr: '' };
    }
    if (String(request.args?.[1] ?? '').includes('printf %s "$HOME"')) return { code: 0, stdout: '/home/user', stderr: '' };
    if (request.command === 'sh' && script.includes('cordis.patch.yml')) return { code: 0, stdout: '- id: remote-entry\n', stderr: '' };
    if (request.command === 'node' && request.args?.includes('--dump-config')) return { code: 0, stdout: '[]\n', stderr: '' };
    if (request.command === 'mv') return { code: 0, stdout: '', stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  };
  const result = await fixture.service.syncDiscovered(record.id, { instanceId: INSTANCE });
  assert.equal(result.ok, true);
  assert.deepEqual(result.items.map((item) => [item.name, item.ok]), [['dsh-missing', true]]);
  assert.match(state.installs[0], /exec 'node' 'dsh' 'plugin' '--profile' 'web' 'install'/u);
  assert.equal(result.changed, true);
  assert.deepEqual(result.config.appended, ['local-only-entry']);
  assert.ok(state.uploaded >= 1);
  assert.equal(result.restarted.instanceId, 'b'.repeat(32));
});

/**
 * A connected host whose sync can be held open at the plugin-install step:
 * `state.release()` lets it finish. One plugin is installable, the
 * configuration converges without appendable entries, and the restart at the
 * end revives the card on a new instance.
 */
async function gatedSyncFixture(t, { holdInstall = false, idleDisconnectMs } = {}) {
  const localHome = mkdtempSync(path.join(os.tmpdir(), 'sync-home-'));
  mkdirSync(path.join(localHome, 'profiles', 'desktop'), { recursive: true });
  writeFileSync(path.join(localHome, 'profiles', 'desktop', 'package.json'), JSON.stringify({ dependencies: { 'dsh-missing': '1.0.0' }, dsh: { profile: { bundles: ['@deepseek-ai/dsh-web-app', 'dsh-missing'] } } }));
  t.after(() => rmSync(localHome, { recursive: true, force: true }));
  const fixture = await serviceFixture({
    ...Number.isSafeInteger(idleDisconnectMs) ? { idleDisconnectMs } : {},
  });
  t.after(fixture.close);
  fixture.service.localHome = () => localHome;
  const record = await fixture.store.upsert({ hostAlias: 'p0-test', syncPolicy: { appearance: false } });
  await fixture.service.connect(record.id);
  const session = fixture.service.session(record.id);
  const state = { alive: true, card: card(), installs: 0, gate: null, release: null };
  state.gate = new Promise((resolve) => { state.release = resolve; });
  session.channel.upload = async () => {};
  session.channel.exec = async (request) => {
    fixture.state.execs.push(request);
    const script = String(request.args?.[1] ?? '');
    if (request.command === 'node' && request.args?.[0] === '-e' && String(request.args?.[1] ?? '').includes('process.stdout.write(JSON.stringify(out))')) {
      return { code: 0, stdout: targetStateJson(), stderr: '' };
    }
    if (request.command === 'sh' && script.includes('kill -0')) return { code: 0, stdout: state.alive ? `${state.card.pid}\n` : '', stderr: '' };
    if (request.command === 'kill') { state.alive = false; return { code: 0, stdout: '', stderr: '' }; }
    if (request.command === 'sh' && script.includes('profiles/web/package.json')) return { code: 0, stdout: JSON.stringify({ dependencies: {} }), stderr: '' };
    if (request.command === 'sh' && script.includes("'plugin' '--profile'")) {
      state.installs += 1;
      if (holdInstall) await state.gate;
      return { code: 0, stdout: 'installed\n', stderr: '' };
    }
    if (request.command === 'sh' && script.includes('nohup')) {
      state.alive = true;
      state.card = card({ instanceId: 'b'.repeat(32), pid: 9876, port: 3081 });
      return { code: 0, stdout: '', stderr: '' };
    }
    if (request.command === 'sh' && script.includes('workspace-hosts')) {
      return { code: 0, stdout: state.alive ? `${JSON.stringify(state.card)}\n` : '', stderr: '' };
    }
    if (script.includes('printf %s "$HOME"')) return { code: 0, stdout: '/home/user', stderr: '' };
    if (request.command === 'sh' && script.includes('cordis.patch.yml')) return { code: 0, stdout: '', stderr: '' };
    if (request.command === 'node' && request.args?.includes('--dump-config')) return { code: 0, stdout: '[]\n', stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  };
  return { fixture, record, state };
}

test('a second sync on the same host is refused while one is running', async (t) => {
  const { fixture, record, state } = await gatedSyncFixture(t, { holdInstall: true });
  const first = fixture.service.syncDiscovered(record.id, { instanceId: INSTANCE });
  await waitFor(() => state.installs === 1);
  assert.equal(fixture.service.publicConnection(record.id).operation, 'sync');
  await assert.rejects(
    fixture.service.syncDiscovered(record.id, { instanceId: INSTANCE }),
    (cause) => cause.code === 'HOST_BUSY',
  );
  state.release();
  const result = await first;
  assert.equal(result.ok, true);
  assert.deepEqual(result.items.map((item) => [item.name, item.ok]), [['dsh-missing', true]]);
  assert.equal(fixture.service.publicConnection(record.id).operation, null);
});

test('a caller that goes away does not abort an in-flight sync', async (t) => {
  const { fixture, record } = await gatedSyncFixture(t, {});
  // The route layer no longer forwards the request signal: a panel closed
  // mid-sync leaves the remote change to finish on the service's own signal.
  const controller = new AbortController();
  controller.abort();
  const result = await fixture.service.syncDiscovered(record.id, { instanceId: INSTANCE, signal: controller.signal });
  assert.equal(result.ok, true);
  assert.deepEqual(result.items.map((item) => [item.name, item.ok]), [['dsh-missing', true]]);
  assert.equal(result.restarted.instanceId, 'b'.repeat(32));
});

test('a running sync holds the channel open and the channel stays after it', async (t) => {
  const { fixture, record, state } = await gatedSyncFixture(t, { holdInstall: true });
  assert.equal(fixture.service.session(record.id).connected, true);
  const first = fixture.service.syncDiscovered(record.id, { instanceId: INSTANCE });
  await waitFor(() => state.installs === 1);
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(fixture.service.session(record.id).connected, true, 'an operation keeps the channel open');
  state.release();
  assert.equal((await first).ok, true);
  // Nothing disconnects on a timer any more: the connection is a desired state.
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(fixture.service.session(record.id).connected, true);
});

test('sync reports a failed restart instead of claiming the Host came back', async (t) => {
  const localHome = (await import('node:fs')).mkdtempSync((await import('node:path')).join((await import('node:os')).tmpdir(), 'sync-home-'));
  const fsMod = await import('node:fs');
  fsMod.mkdirSync((await import('node:path')).join(localHome, 'profiles', 'web'), { recursive: true });
  fsMod.mkdirSync((await import('node:path')).join(localHome, 'profiles', 'desktop'), { recursive: true });
  fsMod.writeFileSync((await import('node:path')).join(localHome, 'profiles', 'desktop', 'package.json'), JSON.stringify({ dependencies: { 'dsh-missing': '1.0.0' }, dsh: { profile: { bundles: ['@deepseek-ai/dsh-web-app', 'dsh-missing'] } } }));
  t.after(() => fsMod.rmSync(localHome, { recursive: true, force: true }));
  const fixture = await serviceFixture();
  t.after(fixture.close);
  fixture.service.localHome = () => localHome;
  const record = await fixture.store.upsert({ hostAlias: 'p0-test', syncPolicy: { appearance: false } });
  await fixture.service.connect(record.id);
  const session = fixture.service.session(record.id);
  const state = { alive: true, card: card(), installs: [], uploaded: 0 };
  session.channel.upload = async () => { state.uploaded += 1; };
  session.channel.exec = async (request) => {
    fixture.state.execs.push(request);
    const script = String(request.args?.[1] ?? '');
    if (request.command === 'node' && request.args?.[0] === '-e' && String(request.args?.[1] ?? '').includes('process.stdout.write(JSON.stringify(out))')) {
      return { code: 0, stdout: targetStateJson(), stderr: '' };
    }
    if (request.command === 'sh' && script.includes('kill -0')) return { code: 0, stdout: state.alive ? `${state.card.pid}\n` : '', stderr: '' };
    if (request.command === 'kill') { state.alive = false; return { code: 0, stdout: '', stderr: '' }; }
    if (request.command === 'sh' && script.includes('profiles/web/package.json')) return { code: 0, stdout: JSON.stringify({ dependencies: {} }), stderr: '' };
    if (request.command === 'sh' && script.includes('nohup')) return { code: 1, stdout: '', stderr: '' };
    if (request.command === 'sh' && script.includes('workspace-hosts')) {
      return { code: 0, stdout: state.alive ? `${JSON.stringify(state.card)}\n` : '', stderr: '' };
    }
    if (request.command === 'sh' && script.includes("'plugin' '--profile'")) {
      state.installs.push(script);
      return { code: 0, stdout: 'installed\n', stderr: '' };
    }
    if (String(request.args?.[1] ?? '').includes('printf %s "$HOME"')) return { code: 0, stdout: '/home/user', stderr: '' };
    if (request.command === 'sh' && script.includes('cordis.patch.yml')) return { code: 0, stdout: '', stderr: '' };
    if (request.command === 'node' && request.args?.includes('--dump-config')) return { code: 0, stdout: '[]\n', stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  };
  const result = await fixture.service.syncDiscovered(record.id, { instanceId: INSTANCE });
  assert.equal(result.ok, false);
  assert.deepEqual(result.items.map((item) => [item.name, item.ok]), [['dsh-missing', false]]);
  assert.equal(result.changed, false);
  // The restart died after the old process was stopped: rollback runs and the
  // result never claims the Host came back.
  assert.equal(result.restarted, null);
  assert.equal(result.restartFailed, true);
  assert.equal(typeof result.restartError?.code, 'string');
  assert.equal(typeof result.error, 'string');
});

test('web/open adopts or starts a guest Host instead of a controller instance', async (t) => {
  const fixture = await serviceFixture(); // local version 1.0.0
  t.after(fixture.close);
  const record = await fixture.store.upsert({ hostAlias: 'p0-test', syncPolicy: { appearance: false } });
  await fixture.service.connect(record.id);
  const instancesAfterConnect = fixture.state.instances.length;
  const session = fixture.service.session(record.id);
  const runtime = fixture.service.runtime(record.id);
  const cards = [];
  let started = 0;
  let alive = true;
  session.channel.exec = async (request) => {
    fixture.state.execs.push(request);
    const script = String(request.args?.[1] ?? '');
    if (request.command === 'sh' && script.includes('command -v node')) {
      return { code: 0, stdout: '/opt/node\n/opt/dsh\n', stderr: '' };
    }
    if (request.command === '/opt/node' && request.args?.[0] === '/opt/dsh' && request.args?.includes('--version')) {
      return { code: 0, stdout: '1.0.0\n', stderr: '' };
    }
    if (request.command === 'sh' && script.includes('nohup')) {
      started += 1;
      const now = new Date().toISOString();
      cards.push(card({ hostKey: 'profile:web', profile: 'web', pid: 5555, port: 3090, url: 'http://127.0.0.1:3090/?token=guest-token', cwd: '/home/user', argv: ['/opt/node', '/opt/dsh'], startedAt: now, heartbeatAt: now }));
      return { code: 0, stdout: '', stderr: '' };
    }
    if (request.command === 'sh' && script.includes('workspace-hosts')) {
      return { code: 0, stdout: cards.map((item) => JSON.stringify(item)).join('\n') + (cards.length ? '\n' : ''), stderr: '' };
    }
    if (request.command === 'sh' && script.includes('kill -0')) return { code: 0, stdout: alive ? '5555\n' : '', stderr: '' };
    if (request.command === 'kill') { alive = false; return { code: 0, stdout: '', stderr: '' }; }
    if (request.command === 'sh' && script.includes('cordis.patch.yml')) return { code: 0, stdout: '', stderr: '' };
    if (request.command === 'mv') return { code: 0, stdout: '', stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  };
  const forward = { id: 'guest-forward', state: 'active', localHost: '127.0.0.1', localPort: 40_010, remoteHost: '127.0.0.1', remotePort: 3090 };
  runtime.portManager = { closed: false, list: () => [forward], add: async () => forward, on() {}, off() {} };

  const opened = await fixture.service.webOpen(record.id, { profileId: 'web' });
  assert.equal(opened.guest, true);
  assert.equal(opened.instanceId.length, 32);
  assert.equal(opened.url, 'http://127.0.0.1:40010/?token=guest-token');
  assert.equal(started, 1, 'the remote dsh was started once');
  assert.equal(fixture.state.instances.length, instancesAfterConnect, 'no controller instance was created');

  const attached = await fixture.service.webAttach(record.id, { instanceId: opened.instanceId });
  assert.equal(attached.url, opened.url);

  const stopped = await fixture.service.webStop(record.id, { instanceId: opened.instanceId });
  assert.equal(stopped.stopped, true);
  assert.equal(alive, false);
});

test('cleanup removes the old runtime directories and reports the freed size', async (t) => {
  const fixture = await serviceFixture();
  t.after(fixture.close);
  const record = await fixture.store.upsert({ hostAlias: 'p0-test', syncPolicy: { appearance: false } });
  await fixture.service.connect(record.id);
  const session = fixture.service.session(record.id);
  session.channel.exec = async (request) => {
    fixture.state.execs.push(request);
    const script = String(request.args?.[1] ?? '');
    if (script.includes('du -sk')) return { code: 0, stdout: '2048\n', stderr: '' };
    if (script.includes('rm -rf servers')) return { code: 0, stdout: '/home/test/.dsh/ssh-remote\n', stderr: '' };
    if (script.includes('workspace-hosts')) return { code: 0, stdout: '', stderr: '' };
    if (script.includes('kill -0')) return { code: 0, stdout: '', stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  };
  const result = await fixture.service.cleanupRemoteRuntime(record.id);
  assert.equal(result.ok, true);
  assert.equal(result.freedBytes, 2048 * 1024);
  const cleanup = fixture.state.execs.find((request) => String(request.args?.[1] ?? '').includes('rm -rf servers'));
  assert.match(cleanup.args[1], /instances locks logs tmp/u);
});

test('cleanup is refused while a controller-managed Host is running', async (t) => {
  const fixture = await serviceFixture();
  t.after(fixture.close);
  const record = await fixture.store.upsert({ hostAlias: 'p0-test', syncPolicy: { appearance: false } });
  await fixture.service.connect(record.id);
  const session = fixture.service.session(record.id);
  session.channel.exec = async (request) => {
    const script = String(request.args?.[1] ?? '');
    if (script.includes('workspace-hosts')) {
      return { code: 0, stdout: JSON.stringify({ ...card(), supervised: true, pid: 4242 }) + '\n', stderr: '' };
    }
    if (script.includes('kill -0')) return { code: 0, stdout: '4242\n', stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  };
  await assert.rejects(
    fixture.service.cleanupRemoteRuntime(record.id),
    (error) => error.code === 'REMOTE_RUNTIME_IN_USE',
  );
});

/**
 * A Host whose loader refuses one of the local patch entries. The entry is
 * absent from the remote file forever (the Host has no row for it), which is
 * exactly the case that used to keep the row "out of sync" on every read.
 */
async function refusedEntryFixture(t) {
  const localHome = mkdtempSync(path.join(os.tmpdir(), 'refused-home-'));
  mkdirSync(path.join(localHome, 'profiles', 'desktop'), { recursive: true });
  writeFileSync(path.join(localHome, 'profiles', 'desktop', 'cordis.patch.yml'),
    '- id: local-only-entry\n  disabled: true\n- id: refused-entry\n  disabled: true\n');
  t.after(() => rmSync(localHome, { recursive: true, force: true }));
  const fixture = await serviceFixture({
    localBundles: async () => [],
  });
  t.after(fixture.close);
  fixture.service.localHome = () => localHome;
  fixture.service.configSchemas = {
    'local-only-entry': { type: 'object', meta: {}, dict: {} },
    'refused-entry': { type: 'object', meta: {}, dict: {} },
  };
  const record = await fixture.store.upsert({ hostAlias: 'p0-test', syncPolicy: { appearance: false } });
  await fixture.service.connect(record.id);
  const session = fixture.service.session(record.id);
  const state = { alive: true, card: card(), patch: '', deps: {}, uploads: 0, validations: 0 };
  session.channel.upload = async () => { state.uploads += 1; };
  session.channel.exec = async (request) => {
    fixture.state.execs.push(request);
    const script = String(request.args?.[1] ?? '');
    if (request.command === 'node' && request.args?.[0] === '-e' && String(request.args?.[1] ?? '').includes('process.stdout.write(JSON.stringify(out))')) {
      return { code: 0, stdout: targetStateJson({ manifest: { name: 'dsh-profile-web', dependencies: state.deps, dsh: { profile: { bundles: ['@deepseek-ai/dsh-web-app'] } } }, patchText: state.patch }), stderr: '' };
    }
    if (request.command === 'sh' && script.includes('kill -0')) {
      return { code: 0, stdout: state.alive ? `${state.card.pid}\n` : '', stderr: '' };
    }
    if (request.command === 'sh' && /cordis\.patch\.yml/u.test(script)) return { code: 0, stdout: state.patch, stderr: '' };
    if (request.command === 'sh' && script.includes('profiles/web/package.json')) {
      return { code: 0, stdout: JSON.stringify({ dependencies: state.deps }), stderr: '' };
    }
    if (request.command === 'sh' && script.includes('workspace-hosts')) {
      return { code: 0, stdout: state.alive ? `${JSON.stringify(state.card)}\n` : '', stderr: '' };
    }
    if (request.command === 'sh' && script.includes('nohup')) {
      state.alive = true;
      state.card = card({ instanceId: 'b'.repeat(32), pid: 9876, port: 3081 });
      return { code: 0, stdout: '', stderr: '' };
    }
    if (request.command === 'kill') { state.alive = false; return { code: 0, stdout: '', stderr: '' }; }
    if (script.includes('printf %s "$HOME"')) return { code: 0, stdout: '/home/user', stderr: '' };
    if (request.command === 'sh' && script.includes('test -f')) return { code: 1, stdout: 'no', stderr: '' };
    if (request.command === 'node' && request.args?.includes('--dump-config')) {
      state.validations += 1;
      if (state.validations > 1) return { code: 0, stdout: '[]\n', stderr: '' };
      // The Host keeps the accepted entry and reports the other one as unknown.
      state.patch = '- id: local-only-entry\n  disabled: true\n';
      return { code: 0, stdout: '[]\n', stderr: 'patch: entry "refused-entry" not found\n' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  return { fixture, record, state };
}

test('an entry the Host refuses stops counting as pending after one sync', async (t) => {
  const { fixture, record, state } = await refusedEntryFixture(t);

  const before = await fixture.service.webList(record.id);
  assert.equal(before.hosts[0].syncPending, true, 'a really absent entry is pending');
  assert.equal(before.hosts[0].syncCounts.config, 2);

  const result = await fixture.service.syncDiscovered(record.id, { instanceId: INSTANCE });
  assert.equal(result.ok, true);
  assert.deepEqual(result.config.appended, ['local-only-entry']);
  assert.deepEqual(result.config.dropped, ['refused-entry']);

  // The Host accepted one entry and refused the other; the refused one is
  // remembered, so the row no longer claims there is work to do.
  const after = await fixture.service.webList(record.id);
  assert.equal(after.hosts[0].syncPending, false, 'nothing a sync could still apply');
  assert.equal(after.hosts[0].syncCounts.config, 0);
  assert.equal(after.hosts[0].syncCounts.unsupported, 1);

  const uploads = state.uploads;
  // The first sync restarted the Host, so the second one targets its successor.
  await fixture.service.syncDiscovered(record.id, { instanceId: result.restarted?.instanceId ?? INSTANCE });
  assert.equal(state.uploads, uploads, 'a second sync rewrites nothing');
  assert.equal(fixture.store.get(record.id).lastSyncedAt !== null, true, 'the sync is recorded');
});

test('a changed Desktop config gives a refused entry another chance', async (t) => {
  const { fixture, record, state } = await refusedEntryFixture(t);
  await fixture.service.syncDiscovered(record.id, { instanceId: INSTANCE });
  assert.equal((await fixture.service.webList(record.id)).hosts[0].syncPending, false);

  // The rejection is tied to the refused Desktop content hash. Changing that
  // entry on Desktop offers it once more; unrelated remote changes do not.
  state.deps = { 'dsh-new-row-provider': '1.0.0' };
  assert.equal((await fixture.service.webList(record.id)).hosts[0].syncPending, false);
  writeFileSync(path.join(fixture.service.localHome(), 'profiles', 'desktop', 'cordis.patch.yml'),
    '- id: local-only-entry\n  disabled: true\n- id: refused-entry\n  disabled: false\n');
  const retried = await fixture.service.webList(record.id);
  assert.equal(retried.hosts[0].syncPending, true);
  assert.equal(retried.hosts[0].syncCounts.config, 1);
});
