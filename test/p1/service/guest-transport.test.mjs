import assert from 'node:assert/strict';
import test from 'node:test';

import { serviceFixture } from './helpers.mjs';

const INSTANCE = 'c'.repeat(32);
const CARD = {
  version: 1,
  instanceId: INSTANCE,
  hostKey: 'profile:web',
  profile: 'web',
  pid: 7777,
  port: 3095,
  url: 'http://127.0.0.1:3095/?token=guest-token',
  startedAt: new Date().toISOString(),
  heartbeatAt: new Date().toISOString(),
  supervised: false,
  cwd: '/home/user',
  argv: ['/opt/node', '/opt/dsh'],
};

function fakeGuestChannel() {
  const handlers = new Map();
  const channel = {
    closed: false,
    async exec(request) {
      const script = String(request.args?.[1] ?? '');
      if (script.includes('ls -1')) return { code: 0, stdout: 'web\n', stderr: '' };
      if (script.includes('cat "$HOME/.dsh/profiles/web/package.json"')) {
        return { code: 0, stdout: JSON.stringify({ dsh: { profile: { bundles: ['@deepseek-ai/dsh-web-app'] } } }), stderr: '' };
      }
      if (script.includes('workspace-hosts')) return { code: 0, stdout: `${JSON.stringify(CARD)}\n`, stderr: '' };
      if (script.includes('kill -0')) return { code: 0, stdout: `${CARD.pid}\n`, stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    },
    async upload() {},
    on() {},
    off() {},
    once(event, listener) { handlers.set(event, listener); },
    emit() {},
    async close() { channel.closed = true; },
  };
  return channel;
}

async function guestFixture(t) {
  const fixture = await serviceFixture({ transport: 'guest', openGuestChannel: async () => {
    const channel = globalThis.__guestChannel;
    return { channel, controller: null, installed: null, artifact: null, target: null, transportMode: 'guest' };
  } });
  t.after(fixture.close);
  globalThis.__guestChannel = fakeGuestChannel();
  const record = await fixture.store.upsert({ hostAlias: 'p0-test', syncPolicy: { appearance: false } });
  return { fixture, record };
}

test('guest transport connects with the SSH channel alone', async (t) => {
  const { fixture, record } = await guestFixture(t);
  const connected = await fixture.service.connect(record.id);
  assert.equal(connected.ok, true);
  assert.equal(connected.browserUrl, null);
  assert.equal(fixture.state.instances.length, 0, 'no controller instance is created');
  assert.equal(fixture.service.session(record.id).connected, true);
});

test('a guest connect reports connecting, never the removed installing phase', async (t) => {
  const { waitFor } = await import('./helpers.mjs');
  let release = null;
  const gate = new Promise((resolve) => { release = resolve; });
  const fixture = await serviceFixture({
    openGuestChannel: async () => {
      await gate;
      return { channel: fakeGuestChannel(), controller: null };
    },
  });
  t.after(fixture.close);
  const record = await fixture.store.upsert({ hostAlias: 'p0-test', syncPolicy: { appearance: false } });
  const pending = fixture.service.connect(record.id);
  await waitFor(() => fixture.service.publicConnection(record.id).phase === 'connecting');
  release();
  await pending;
  assert.equal(fixture.service.publicConnection(record.id).phase, 'connected');
});

test('guest transport lists profiles and running Hosts from the remote machine', async (t) => {
  const { fixture, record } = await guestFixture(t);
  await fixture.service.connect(record.id);
  const listed = await fixture.service.webList(record.id);
  assert.equal(listed.connected, true);
  assert.deepEqual(listed.profiles, [{ id: 'web', name: 'web', web: true }]);
  assert.equal(listed.hosts.length, 1);
  assert.equal(listed.hosts[0].instanceId, INSTANCE);
  assert.equal(listed.hosts[0].state, 'running');
});

test('guest transport opens the reported Host instead of starting a controller one', async (t) => {
  const { fixture, record } = await guestFixture(t);
  await fixture.service.connect(record.id);
  const runtime = fixture.service.runtime(record.id);
  const forward = { id: 'guest-forward', state: 'active', localHost: '127.0.0.1', localPort: 40_020, remoteHost: '127.0.0.1', remotePort: 3095 };
  runtime.portManager = { closed: false, list: () => [forward], add: async () => forward, on() {}, off() {} };
  const opened = await fixture.service.webOpen(record.id, { profileId: 'web' });
  assert.equal(opened.guest, true);
  assert.equal(opened.url, 'http://127.0.0.1:40020/?token=guest-token');
  assert.equal(fixture.state.instances.length, 0);
});

test('a dropped SSH channel reconnects in the background', async (t) => {
  const { SshRemoteService } = await import('../../../packages/shell/src/host/ssh-remote/service.js');
  const { ConnectionStore } = await import('../../../packages/shell/src/host/ssh-remote/store.js');
  const { guestChannel, memoryStorage, waitForPhase } = await import('./helpers.mjs');
  const store = await new ConnectionStore(memoryStorage()).open();
  const channels = [];
  const service = new SshRemoteService({
    store,
    localVersion: async () => '1.0.0',
    localBundles: async () => [],
    localReturnUrl: 'http://127.0.0.1:54542',
    openGuestChannel: async () => {
      const channel = guestChannel();
      channels.push(channel);
      return { channel, controller: null, transportMode: 'guest' };
    },
  });
  t.after(async () => { await service.close().catch(() => {}); await store.close().catch(() => {}); });
  const record = await store.upsert({ hostAlias: 'p0-test' });
  await service.connect(record.id);
  assert.equal(channels.length, 1);
  await channels[0].close();
  await waitForPhase(service, record.id, 'reconnecting');
  await waitForPhase(service, record.id, 'connected', 6_000);
  assert.equal(channels.length, 2, 'the service dials a fresh channel');
  assert.equal(service.publicConnection(record.id).connected, true);
});

test('a switched-off connection is not redialled after the channel drops', async (t) => {
  const { SshRemoteService } = await import('../../../packages/shell/src/host/ssh-remote/service.js');
  const { ConnectionStore } = await import('../../../packages/shell/src/host/ssh-remote/store.js');
  const { guestChannel, memoryStorage } = await import('./helpers.mjs');
  const store = await new ConnectionStore(memoryStorage()).open();
  const channels = [];
  const service = new SshRemoteService({
    store,
    localVersion: async () => '1.0.0',
    localBundles: async () => [],
    localReturnUrl: 'http://127.0.0.1:54542',
    openGuestChannel: async () => {
      const channel = guestChannel();
      channels.push(channel);
      return { channel, controller: null, transportMode: 'guest' };
    },
  });
  t.after(async () => { await service.close().catch(() => {}); await store.close().catch(() => {}); });
  // The switch is off, so this connection is not a desired state.
  const record = await store.upsert({ hostAlias: 'p0-test', autoConnect: false });
  await service.connect(record.id);
  assert.equal(channels.length, 1);
  await channels[0].close();
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(channels.length, 1, 'no redial for a connection the user turned off');
  assert.notEqual(service.publicConnection(record.id).phase, 'reconnecting');
});

test('a transient transport failure retries once after reconnecting', async (t) => {
  const { SshRemoteService } = await import('../../../packages/shell/src/host/ssh-remote/service.js');
  const { ConnectionStore } = await import('../../../packages/shell/src/host/ssh-remote/store.js');
  const { guestChannel, memoryStorage } = await import('./helpers.mjs');
  const store = await new ConnectionStore(memoryStorage()).open();
  let dials = 0;
  const service = new SshRemoteService({
    store,
    localVersion: async () => '1.0.0',
    localBundles: async () => [],
    localReturnUrl: 'http://127.0.0.1:54542',
    openGuestChannel: async () => { dials += 1; return { channel: guestChannel(), controller: null, transportMode: 'guest' }; },
  });
  t.after(async () => { await service.close().catch(() => {}); await store.close().catch(() => {}); });
  const record = await store.upsert({ hostAlias: 'p0-test' });
  await service.connect(record.id);
  let runs = 0;
  const result = await service.withTransportRetry(record.id, async () => {
    runs += 1;
    if (runs === 1) {
      const cause = new Error('channel died');
      cause.code = 'SSH_EXEC_FAILED';
      throw cause;
    }
    return 'ok';
  });
  assert.equal(result, 'ok');
  assert.equal(runs, 2);
  assert.equal(dials, 2, 'the retry dials a fresh channel');
});

test('a connected host stays connected: no idle disconnect, no redial', async (t) => {
  const { SshRemoteService } = await import('../../../packages/shell/src/host/ssh-remote/service.js');
  const { ConnectionStore } = await import('../../../packages/shell/src/host/ssh-remote/store.js');
  const { guestChannel, memoryStorage } = await import('./helpers.mjs');
  const store = await new ConnectionStore(memoryStorage()).open();
  let dials = 0;
  const service = new SshRemoteService({
    store,
    localVersion: async () => '1.0.0',
    localBundles: async () => [],
    localReturnUrl: 'http://127.0.0.1:54542',
    openGuestChannel: async () => { dials += 1; return { channel: guestChannel(), controller: null, transportMode: 'guest' }; },
  });
  t.after(async () => { await service.close().catch(() => {}); await store.close().catch(() => {}); });
  const record = await store.upsert({ hostAlias: 'p0-test' });
  await service.connect(record.id);
  assert.equal(service.publicConnection(record.id).connected, true);
  // The switch is the desired state: an idle connection is not closed behind
  // the user's back, so nothing has to be redialled later.
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(service.publicConnection(record.id).connected, true);
  assert.equal(dials, 1);
});

test('an open tab forward keeps the channel alive', async (t) => {
  const { SshRemoteService } = await import('../../../packages/shell/src/host/ssh-remote/service.js');
  const { ConnectionStore } = await import('../../../packages/shell/src/host/ssh-remote/store.js');
  const { guestChannel, memoryStorage } = await import('./helpers.mjs');
  const store = await new ConnectionStore(memoryStorage()).open();
  const service = new SshRemoteService({
    store,
    idleDisconnectMs: 40,
    localVersion: async () => '1.0.0',
    localBundles: async () => [],
    localReturnUrl: 'http://127.0.0.1:54542',
    openGuestChannel: async () => ({ channel: guestChannel(), controller: null, transportMode: 'guest' }),
  });
  t.after(async () => { await service.close().catch(() => {}); await store.close().catch(() => {}); });
  const record = await store.upsert({ hostAlias: 'p0-test' });
  service.runtime(record.id).portManager = { list: () => [{ state: 'active', remotePort: 3080, localPort: 40_000 }] };
  await service.connect(record.id);
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(service.publicConnection(record.id).connected, true);
});
