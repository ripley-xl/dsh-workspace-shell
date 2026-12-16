import test from 'node:test';
import assert from 'node:assert/strict';

import {
  detachedCommandLine, forwardedUrl, installRemotePlugin, interpreterBinDirectory, parseHostCards, pinnedArgv, publicHost,
  readHostCard, readRemoteHostCards, respawnRemoteProcess,
} from '../../../packages/shell/src/host/ssh-remote/remote-hosts.js';

const ID = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';

function card(overrides = {}) {
  const now = new Date().toISOString();
  return {
    version: 1,
    instanceId: ID,
    hostKey: 'profile:web',
    profile: 'web',
    pid: 1234,
    port: 3080,
    url: 'http://127.0.0.1:3080/?token=secret',
    startedAt: now,
    heartbeatAt: now,
    supervised: false,
    cwd: '/home/user',
    argv: ['node', 'dsh'],
    guestVersion: '0.6.1',
    ...overrides,
  };
}

test('a valid card is accepted without exposing anything extra', () => {
  const result = readHostCard(JSON.stringify(card()), ID);
  assert.equal(result.code, undefined);
  assert.equal(result.card.instanceId, ID);
  assert.equal(result.card.profileId, 'web');
  assert.equal(result.card.port, 3080);
  assert.equal(result.card.url, 'http://127.0.0.1:3080/?token=secret');
  const visible = publicHost(result.card);
  assert.equal('url' in visible, false, 'the authenticated URL is not part of the listing');
  assert.equal(JSON.stringify(visible).includes('secret'), false);
});

test('cards that could not describe a reachable Host are refused', () => {
  assert.equal(readHostCard('{bad json', ID).code, 'HOST_CARD_INVALID');
  assert.equal(readHostCard(JSON.stringify(card({ version: 2 })), ID).code, 'HOST_CARD_INVALID');
  assert.equal(readHostCard(JSON.stringify(card({ instanceId: 'f'.repeat(32) })), ID).code, 'HOST_CARD_INVALID');
  assert.equal(readHostCard(JSON.stringify(card({ pid: 0 })), ID).code, 'HOST_CARD_INVALID');
  assert.equal(readHostCard(JSON.stringify(card({ port: 70_000 })), ID).code, 'HOST_CARD_INVALID');
  assert.equal(readHostCard(JSON.stringify(card({ supervised: 'yes' })), ID).code, 'HOST_CARD_INVALID');
  assert.equal(readHostCard(JSON.stringify(card({ startedAt: 'not a date' })), ID).code, 'HOST_CARD_INVALID');
  assert.equal(readHostCard(JSON.stringify(card({ url: 'http://example.com:3080/' })), ID).code, 'HOST_CARD_URL_REJECTED');
  assert.equal(readHostCard(JSON.stringify(card({ url: 'http://user:pw@127.0.0.1:3080/' })), ID).code, 'HOST_CARD_URL_REJECTED');
  assert.equal(readHostCard(JSON.stringify(card({ url: 'https://127.0.0.1:3080/' })), ID).code, 'HOST_CARD_URL_REJECTED');
});

test('the concatenated card stream keeps valid hosts, newest first', () => {
  const older = card({ instanceId: 'b'.repeat(32), startedAt: '2026-11-10T00:00:00.000Z' });
  const newer = card({ instanceId: 'c'.repeat(32), startedAt: '2026-11-10T01:00:00.000Z' });
  const output = [JSON.stringify(older), JSON.stringify(newer), JSON.stringify(card({ instanceId: 'c'.repeat(32) })), '', 'not json', JSON.stringify(card({ instanceId: 'd'.repeat(32), url: 'http://example.com/' }))].join('\n');
  const parsed = parseHostCards(output);
  assert.deepEqual(parsed.hosts.map((host) => host.instanceId), ['c'.repeat(32), 'b'.repeat(32)]);
  assert.equal(parsed.skipped.length, 2, 'garbage and a rejected URL are reported, a duplicate is not');
});

test('a missing card directory reads as an empty list', async () => {
  const channel = {
    async exec(request) {
      assert.equal(request.command, 'sh');
      assert.equal(request.args[0], '-c');
      return { code: 0, stdout: '' };
    },
  };
  assert.deepEqual(await readRemoteHostCards(channel), { hosts: [], skipped: [] });
});

test('a failed remote read becomes a typed error', async () => {
  const channel = { async exec() { return { code: 127, stdout: '', stderr: 'sh: not found' }; } };
  await assert.rejects(readRemoteHostCards(channel), (error) => error.code === 'REMOTE_HOST_DISCOVERY_FAILED');
});

test('the forwarded URL keeps the token and only moves host and port', () => {
  assert.equal(forwardedUrl('http://127.0.0.1:3080/?token=abc', 40_001), 'http://127.0.0.1:40001/?token=abc');
  assert.equal(forwardedUrl('http://127.0.0.1:3080/app/?token=abc', 40_001), 'http://127.0.0.1:40001/app/?token=abc');
  assert.throws(() => forwardedUrl('http://127.0.0.1:3080/', 0), (error) => error.code === 'TUNNEL_FAILED');
});

test('sync plans missing plugins and upgrades, never downgrades or pushes local paths', async () => {
  const { planDiscoveredSync } = await import('../../../packages/shell/src/host/ssh-remote/remote-hosts.js');
  const plan = planDiscoveredSync({
    localBundles: [
      { name: 'dsh-missing', version: '1.0.0' },
      { name: 'dsh-older', version: '2.0.0' },
      { name: 'dsh-newer', version: '1.0.0' },
      { name: 'dsh-same', version: '3.0.0' },
      { name: 'dsh-linked', version: '1.0.0' },
      { name: 'dsh-workspace-shell', version: '0.5.44' },
      { name: '@local/thing', version: '1.0.0' },
      { name: 'dsh-disabled', version: '1.0.0', enabled: false },
    ],
    remoteDependencies: {
      'dsh-older': '1.0.0',
      'dsh-newer': '9.0.0',
      'dsh-same': '3.0.0',
      'dsh-linked': 'link:/Users/me/plugin',
      'dsh-disabled': '0.1.0',
    },
  });
  assert.deepEqual(plan.install.map((item) => [item.name, item.reason]), [
    ['dsh-missing', 'missing'],
    ['dsh-older', 'upgrade'],
  ]);
  assert.deepEqual(plan.skipped.map((item) => [item.name, item.reason]), [
    ['dsh-newer', 'remote-newer'],
    ['dsh-linked', 'local-spec'],
  ]);
});

test('range specs from remote manifests compare by their pinned version', async () => {
  const { planDiscoveredSync } = await import('../../../packages/shell/src/host/ssh-remote/remote-hosts.js');
  // pnpm writes `^x.y.z` into a profile manifest when a plugin was installed
  // without an explicit version; comparing the raw strings used to throw and
  // collapse into "remote-newer", silently skipping real upgrades.
  const plan = planDiscoveredSync({
    localBundles: [
      { name: 'dsh-behind', version: '1.5.0' },
      { name: 'dsh-equal', version: '1.0.0' },
      { name: 'dsh-equal-range', version: '2.0.0' },
      { name: 'dsh-remote-range-newer', version: '1.0.0' },
      { name: 'dsh-unparsable', version: '1.0.0' },
    ],
    remoteDependencies: {
      'dsh-behind': '^1.2.3',
      'dsh-equal': '1.0.0',
      'dsh-equal-range': '^2.0.0',
      'dsh-remote-range-newer': '^9.0.0',
      'dsh-unparsable': 'workspace:*',
    },
  });
  assert.deepEqual(plan.install.map((item) => [item.name, item.reason]), [
    ['dsh-behind', 'upgrade'],
  ]);
  assert.deepEqual(plan.skipped.map((item) => [item.name, item.reason]), [
    ['dsh-remote-range-newer', 'remote-newer'],
    ['dsh-unparsable', 'unknown-spec'],
  ]);
});

test('machine-local specs never leave this computer', async () => {
  const { planDiscoveredSync } = await import('../../../packages/shell/src/host/ssh-remote/remote-hosts.js');
  const plan = planDiscoveredSync({
    localBundles: [
      { name: 'dsh-file', version: 'file:../local-plugin' },
      { name: 'dsh-link', version: 'link:/Users/me/plugin' },
      { name: 'dsh-absolute', version: '/Users/me/plugin' },
      { name: 'dsh-registry', version: '1.0.0' },
    ],
    remoteDependencies: {},
  });
  assert.deepEqual(plan.install.map((item) => item.name), ['dsh-registry']);
  assert.deepEqual(plan.skipped.map((item) => [item.name, item.reason]), [
    ['dsh-file', 'local-source'],
    ['dsh-link', 'local-source'],
    ['dsh-absolute', 'local-source'],
  ]);
});

test('the restart command detaches the Host from the SSH session', async () => {
  const line = detachedCommandLine(['/opt/node', '/opt/dsh', '--profile', 'web'], '/home/user');
  assert.match(line, /command -v setsid/u, 'setsid is preferred so sshd closes the channel');
  assert.match(line, /setsid '\/opt\/node' '\/opt\/dsh' '--profile' 'web'/u);
  assert.match(line, /nohup /u, 'macOS has no setsid; the fallback stays');
  assert.match(line, /^cd '\/home\/user' && /u);
});

test('an interpreter path yields the nvm bin directory on the Host PATH', async () => {
  assert.equal(interpreterBinDirectory('/home/u/.nvm/versions/node/v26.13.0/bin/node'), '/home/u/.nvm/versions/node/v26.13.0/bin');
  assert.equal(interpreterBinDirectory('/home/u/.nvm/versions/node/v26.13.0/bin/pnpm'), '/home/u/.nvm/versions/node/v26.13.0/bin');
  for (const value of ['node', './node', '/node', '/', '', null, undefined, '/home/u/\0node']) {
    assert.equal(interpreterBinDirectory(value), null, `${String(value)} has no usable bin directory`);
  }

  const line = detachedCommandLine(
    ['/home/u/.nvm/versions/node/v26.13.0/bin/node', '/home/u/.nvm/versions/node/v26.13.0/bin/dsh', '--profile', 'web'],
    '/home/u',
    { binDirectory: '/home/u/.nvm/versions/node/v26.13.0/bin' },
  );
  assert.match(line, /^PATH='\/home\/u\/\.nvm\/versions\/node\/v26\.13\.0\/bin':"\$PATH"; export PATH; cd '\/home\/u' && /u);
  assert.match(line, /setsid '\/home\/u\/\.nvm\/versions\/node\/v26\.13\.0\/bin\/node'/u);
});

test('the PATH prefix keeps a quoted bin directory intact', async () => {
  const dir = "/home/o'hara/.nvm/bin";
  const line = detachedCommandLine(['/bin/node'], '/tmp', { binDirectory: dir });
  const expected = "PATH='/home/o'\\''hara/.nvm/bin':\"$PATH\"; export PATH; cd '/tmp' && ";
  assert.equal(line.slice(0, expected.length), expected);
  assert.match(detachedCommandLine(['/bin/node'], '/tmp', { binDirectory: 'bin' }), /^cd '\/tmp' && /u, 'a relative directory is not put on PATH');
  assert.match(detachedCommandLine(['/bin/node'], '/tmp', { binDirectory: '/bin\nrm -rf /' }), /^cd '\/tmp' && /u, 'a control character is refused');
});

test('restarting a Host replays it through a login shell with the interpreter on PATH', async () => {
  const requests = [];
  const channel = { async exec(request) { requests.push(request); return { code: 0, stdout: '', stderr: '' }; } };
  const started = await respawnRemoteProcess(channel, {
    argv: ['/home/u/.nvm/versions/node/v26.13.0/bin/node', '/home/u/.nvm/versions/node/v26.13.0/bin/dsh', '--profile', 'web'],
    cwd: '/home/u/project',
  });
  assert.equal(started, true);
  assert.equal(requests[0].command, 'sh');
  assert.equal(requests[0].args[0], '-lc');
  assert.match(requests[0].args[1], /^PATH='\/home\/u\/\.nvm\/versions\/node\/v26\.13\.0\/bin':"\$PATH"; export PATH; cd '\/home\/u\/project' && /u);
  assert.match(requests[0].args[1], /setsid '\/home\/u\/\.nvm\/versions\/node\/v26\.13\.0\/bin\/node' '\/home\/u\/\.nvm\/versions\/node\/v26\.13\.0\/bin\/dsh' '--profile' 'web'/u);
});

test('a relative interpreter stays a bare command and gets no PATH prefix', async () => {
  const requests = [];
  const channel = { async exec(request) { requests.push(request); return { code: 0, stdout: '', stderr: '' }; } };
  await respawnRemoteProcess(channel, { argv: ['node', 'dsh', '--profile', 'web'], cwd: '/tmp' });
  assert.match(requests[0].args[1], /^cd '\/tmp' && /u);
  assert.match(requests[0].args[1], /setsid 'node' 'dsh' '--profile' 'web'/u);
});

test('restarting a Host pins the port its open tabs are forwarded to', async () => {
  // A Host started by this manager carries `--port 0`; replaying that argv
  // verbatim moves the Host to a new random port and kills every open tab.
  // The replay replaces `0` with the card's port instead.
  assert.deepEqual(pinnedArgv(['node', 'dsh', '--port', '0'], 3080), ['node', 'dsh', '--port', '3080']);
  assert.deepEqual(pinnedArgv(['node', 'dsh'], 3080), ['node', 'dsh', '--port', '3080']);
  assert.deepEqual(pinnedArgv(['node', 'dsh', '--port', '1234'], 3080), ['node', 'dsh', '--port', '1234']);
  assert.deepEqual(pinnedArgv(['node', 'dsh', '--port', '0'], null), ['node', 'dsh', '--port', '0']);
  assert.deepEqual(pinnedArgv(['node', 'dsh', '--port', '0'], 70_000), ['node', 'dsh', '--port', '0']);

  const requests = [];
  const channel = { async exec(request) { requests.push(request); return { code: 0, stdout: '', stderr: '' }; } };
  await respawnRemoteProcess(channel, {
    argv: ['/home/u/.nvm/versions/node/v26.13.0/bin/node', '/home/u/.nvm/versions/node/v26.13.0/bin/dsh', '--profile', 'web', '--port', '0'],
    cwd: '/home/u/project',
    port: 3080,
  });
  assert.match(requests[0].args[1], /'--profile' 'web' '--port' '3080'/u, 'the card port replaces --port 0');
  assert.doesNotMatch(requests[0].args[1], /'0'/u);
});

test('the remote plugin install puts the Host interpreter on PATH before pnpm runs', async () => {
  const requests = [];
  const channel = { async exec(request) { requests.push(request); return { code: 0, stdout: 'installed\n', stderr: '' }; } };
  const result = await installRemotePlugin(channel, {
    argv: ['/home/u/.nvm/versions/node/v26.13.0/bin/node', '/home/u/.nvm/versions/node/v26.13.0/bin/dsh'],
    profileId: 'web',
    spec: 'dsh-chat-import@0.26.5',
  });
  assert.deepEqual(result, { ok: true, code: 0, detail: '' });
  assert.equal(requests[0].args[0], '-lc');
  assert.match(requests[0].args[1], /^PATH='\/home\/u\/\.nvm\/versions\/node\/v26\.13\.0\/bin':"\$PATH"; export PATH; exec '\/home\/u\/\.nvm\/versions\/node\/v26\.13\.0\/bin\/node' '\/home\/u\/\.nvm\/versions\/node\/v26\.13\.0\/bin\/dsh' 'plugin' '--profile' 'web' 'add' 'dsh-chat-import@0\.26\.5'/u);
});

test('an empty card directory reads as an empty list, not a failed command', async () => {
  const channel = { async exec(request) {
    // The remote script ends with `exit 0`; an empty directory must not surface
    // as a read failure while a Host restarts.
    assert.match(String(request.args?.[1] ?? ''), /exit 0$/u);
    return { code: 0, stdout: '', stderr: '' };
  } };
  const { hosts, skipped } = await readRemoteHostCards(channel);
  assert.deepEqual(hosts, []);
  assert.deepEqual(skipped, []);
});
