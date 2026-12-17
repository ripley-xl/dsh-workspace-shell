import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { React, mount, flushEffects, deferred, click } from './react-harness.mjs';
import { createSshLauncher } from '../../../packages/shell/src/ssh-client/ssh-launcher.js';
import { createSshWorkspaceExtension, createSshRequest, createSshComponentPlugin } from '../../../packages/shell/src/ssh-client/workspace-extension.js';

const flush = () => new Promise((resolve) => setImmediate(resolve));
test('SSH launcher and Desktop sync UI live inside the single Shell bundle; Guest remains independent', async () => {
  const read = (name) => readFile(new URL('../../../packages/' + name, import.meta.url), 'utf8');
  const shell = JSON.parse(await read('shell/package.json'));
  const guest = JSON.parse(await read('guest/package.json'));
  const patch = await read('shell/cordis.patch.yml');
  assert.equal(shell.dependencies['@local/dsh-ssh-remote'], undefined);
  assert.equal(shell.dependencies['dsh-workspace-guest'], 'file:../guest');
  assert.equal(shell.dependencies.ssh2, '^1.17.0');
  assert.deepEqual([...patch.matchAll(/id: ([\w-]+)/g)].map((match) => match[1]), ['workspace-shell']);
  assert.match(patch, /group:\s*true/);
  assert.doesNotMatch(patch, /disabled:\s*true/);
  assert.doesNotMatch(patch, /@local\/dsh-ssh-remote/u);
  assert.equal(shell.name, 'dsh-workspace-shell');
  assert.equal(guest.name, 'dsh-workspace-guest');
  await assert.rejects(read('manager/package.json'), { code: 'ENOENT' });
});
function fixture(t, handler = () => ({ ok: true, connections: [] })) {
  const calls = [], inputs = [{ value: '' }];
  // The event channel is polled: the fixture keeps a log with cursors instead of
  // a stream, so a request never stays open.
  const log = [];
  let seq = 0, polls = 0;
  const document = { documentElement: { lang: 'en' } };
  const events = new EventTarget();
  const window = { location: { search: '' },
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
    fetch: async (url, options) => {
    const body = options.body ? JSON.parse(options.body) : {};
    calls.push({ url, options, body });
    const path = url.replace('/api/ssh-remote', '');
    if (path === '/events') {
      polls += 1;
      const cursor = Number.isSafeInteger(body.cursor) ? body.cursor : null;
      if (cursor === null) return Response.json({ ok: true, cursor: seq, reset: true, events: [{ seq, event: 'status', data: { ok: true } }] });
      return Response.json({ ok: true, cursor: seq, reset: false, events: log.filter((entry) => entry.seq > cursor) });
    }
    const result = await handler(path, body, options);
    return Response.json(result);
  } };
  const deps = { window, document, createSshLauncher, eventPollMs: 5 };
  const extension = createSshWorkspaceExtension(React, deps);
  t.after(() => extension.dispose());
  const emit = async (event, data) => {
    seq += 1;
    log.push({ seq, event, data });
    await new Promise((resolve) => setTimeout(resolve, 40));
  };
  return {
    extension, deps, calls, inputs, emit, window,
    polls: () => polls,
    desktop: { createNodeMock: (node) => node.type === 'form' ? { querySelectorAll: () => inputs } : {} },
  };
}

test('component registers with the workspace shell and contributes a settings slot instead of old navigation panels', async (t) => {
  const f = fixture(t);
  let extension, removed = 0;
  const cleanups = [];
  const plugin = createSshComponentPlugin(React, f.deps);
  assert.deepEqual(plugin.inject, ['workspaceShell', 'slots']);
  plugin.apply({ workspaceShell: { registerSshExtension(value) { extension = value; return () => { removed++; }; } }, effect(fn) { const release = fn(); if (typeof release === 'function') cleanups.push(release); } });
  await flush();
  assert.equal(typeof extension.SshLauncher, 'function');
  assert.ok(f.polls() >= 1, 'the extension polls the event channel');
  for (const release of cleanups.reverse()) await release();
  assert.equal(removed, 1);
  const settled = f.polls();
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(f.polls(), settled, 'dispose stops polling');
  const source = await readFile(new URL('../../../packages/shell/client.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /sidebar\.panellist|sidebar\.footer|ManagerPage|EnvironmentView|selectPanel/);
  assert.match(source, /id:'dsh-workspace-shell'/u);
  assert.doesNotMatch(source, /id:'@local\/dsh-ssh-remote'/u);
  assert.match(source, /desktop-sync/u, 'generated Shell bundle carries the Desktop sync settings section');
  assert.match(source, /createSshComponentPlugin/u, 'generated Shell bundle carries the SSH launcher registration');
  assert.doesNotMatch(source, /name:\s*['"]settings\.launcher['"]/u, 'generated Shell bundle never competes for the single settings.launcher slot');
});
test('component registers only the Desktop sync section and opens it through the mounted settings store', async (t) => {
  const f = fixture(t);
  const cleanups = [];
  const registered = [];
  const opened = [];
  const slots = {
    inject(name, callback) { return callback(); },
    register(options, component) { registered.push({ name: options.name, id: options.id, order: options.order, label: options.label, component }); return () => {}; },
    entries(name) {
      if (name !== 'sidebar.settings') return [];
      return [{ options: { store: { create() { return { actions: { openSection(id) { opened.push(id); } } }; } } } }];
    },
  };
  const plugin = createSshComponentPlugin(React, f.deps);
  plugin.apply({
    workspaceShell: { registerSshExtension() { return () => {}; } },
    slots,
    effect(fn) { const release = fn(); if (typeof release === 'function') cleanups.push(release); },
  });
  assert.deepEqual(registered.map((entry) => entry.name), ['settings.section']);
  assert.equal(registered[0].id, 'desktop-sync');
  assert.equal(typeof registered[0].label(), 'string');
  assert.equal(registered[0].component.name, 'DesktopSyncPage');
  const shortcut = new Event('dsh-desktop-sync-open');
  Object.defineProperty(shortcut, 'detail', { value: { hostId: 'host-1' } });
  f.window.dispatchEvent(shortcut);
  assert.deepEqual(opened, ['desktop-sync']);
  for (const release of cleanups.reverse()) await release();
  f.window.dispatchEvent(new Event('dsh-desktop-sync-open'));
  assert.deepEqual(opened, ['desktop-sync'], 'disposed Shell stops listening for launcher shortcuts');
});
for (const location of [{ search: '?workspaceShellEmbedded=1' }, { search: '', hash: '#workspaceShellEmbedded=1' }]) {
  test('embedded Guests activate without waiting for a missing shell: ' + JSON.stringify(location), async (t) => {
    const f = fixture(t); f.deps.window.location = location;
    const plugin = createSshComponentPlugin(React, f.deps);
    assert.deepEqual(plugin.inject, []);
    plugin.apply({ effect() { assert.fail('must not mount'); } });
    const source = await readFile(new URL('../../../packages/shell/client.js', import.meta.url), 'utf8');
    assert.match(source, /id:'dsh-workspace-shell'/u);
    assert.doesNotMatch(source, /id:'@local\/dsh-ssh-remote'/u);
  });
}
test('component status events update sanitized snapshots and dispose drops late responses', async (t) => {
  let connected = true;
  const f = fixture(t, () => ({ ok: true, connections: [{ id: 'c1', name: 'host', connected, token: 'SECRET', url: 'SECRET' }] }));
  f.extension.start(); await flush();
  assert.deepEqual(f.extension.getSnapshot().connections, [{ id: 'c1', name: 'host', connected: true }]);
  connected = false;
  await f.emit('connection', {}); await flush();
  assert.equal(f.extension.getSnapshot().connections[0].connected, false);
  f.extension.dispose();
  assert.deepEqual(f.extension.getSnapshot().connections, []);
  await assert.rejects(f.extension.request('/status'), { code: 'OPERATION_CANCELLED' });
});
test('newer foreground status wins over an older background read', async (t) => {
  const pending = deferred(); let count = 0;
  const f = fixture(t, () => ++count === 1 ? pending.promise : { connections: [{ id: 'new', name: 'New' }] });
  f.extension.start();
  // The opening poll triggers the background read; let it reach the handler.
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(count, 1, 'the background read is the one in flight');
  await f.extension.request('/status');
  pending.resolve({ connections: [{ id: 'old', name: 'Old' }] }); await flush();
  assert.equal(f.extension.getSnapshot().connections[0].id, 'new');
});
test('request surface rejects arbitrary paths, sanitizes errors and propagates cancellation', async () => {
  const lifetime = new AbortController(); let calls = 0;
  const request = createSshRequest(async () => { calls++; return Response.json({ ok: false, error: { code: 'BAD', message: 'SECRET' } }); }, lifetime.signal);
  await assert.rejects(request('https://example.com'), { code: 'WORKSPACE_INVALID_REQUEST' });
  assert.equal(calls, 0);
  await assert.rejects(request('/status'), (cause) => cause.code === 'BAD' && !cause.message.includes('SECRET'));
  lifetime.abort();
  await assert.rejects(request('/status'), { code: 'OPERATION_CANCELLED' });
  assert.equal(calls, 1);
});
test('job-backed requests forward running progress to the caller callback', async () => {
  const progress = [];
  let polls = 0;
  const fetcher = async (url) => {
    if (url.endsWith('/web/open')) return Response.json({ ok: true, job: { id: 'job-open' } }, { status: 202 });
    if (url.endsWith('/job/get')) {
      polls += 1;
      if (polls === 1) return Response.json({ ok: true, job: { id: 'job-open', phase: 'running', progress: { phase: 'installing', fromVersion: '0.3.0-rc.1', toVersion: '0.3.0-rc.2' } } });
      if (polls === 2) return Response.json({ ok: true, job: { id: 'job-open', phase: 'running', progress: { phase: 'restarting', toVersion: '0.3.0-rc.2' } } });
      return Response.json({ ok: true, job: { id: 'job-open', phase: 'done', result: { ok: true, url: 'http://127.0.0.1:4567/?token=secret' } } });
    }
    throw new Error('unexpected ' + url);
  };
  const request = createSshRequest(fetcher);
  const result = await request('/web/open', { body: { hostId: 'c1', profileId: 'web' }, onProgress: (value) => progress.push(value) });
  assert.equal(result.ok, true);
  assert.equal(polls, 3);
  assert.deepEqual(progress, [
    { phase: 'installing', fromVersion: '0.3.0-rc.1', toVersion: '0.3.0-rc.2' },
    { phase: 'restarting', toVersion: '0.3.0-rc.2' },
  ]);
});
test('a remote Host upgrade connects without an upgrade prompt', async (t) => {
  const f = fixture(t, () => ({ ok: true, connections: [] }));
  const modal = [];
  const view = await mount(t, f.extension.Overlay, { onModalChange: (value) => modal.push(value) }, f.desktop);
  const result = await f.extension.request('/connect', { body: { hostId: 'c1' } });
  assert.equal(result.ok, true);
  assert.deepEqual(f.calls.filter((call) => call.url.endsWith('/connect')).map((call) => call.body), [{ hostId: 'c1' }]);
  assert.equal(f.extension.getSnapshot().prompts.length, 0);
  await view.unmount(); assert.equal(modal.at(-1), false);
});
test('a runtime mismatch is reported without a confirmation prompt', async (t) => {
  const f = fixture(t, () => ({
    ok: false,
    error: { code: 'REMOTE_VERSION_MISMATCH', details: { localVersion: '2.0.0' } },
  }));
  const view = await mount(t, f.extension.Overlay, {}, f.desktop);
  await assert.rejects(f.extension.request('/connect', { body: { hostId: 'c1' } }), (cause) => {
    assert.equal(cause.code, 'REMOTE_VERSION_MISMATCH');
    assert.equal(cause.message.includes('SECRET'), false);
    return true;
  });
  assert.equal(f.calls.filter((call) => call.url.endsWith('/connect')).length, 1);
  assert.equal(f.extension.getSnapshot().prompts.length, 0);
  await view.unmount();
});
test('partial synchronization and backup review remain available until dismissed', async (t) => {
  const f = fixture(t, () => ({ ok: true, sync: { ok: false, requiresMerge: true, backup: { path: '/remote/backup' } } }));
  const view = await mount(t, f.extension.Overlay, {}, f.desktop);
  let task;
  await flushEffects(() => { task = f.extension.request('/connect', { body: { hostId: 'c1' } }); });
  const prompt = f.extension.getSnapshot().prompts[0];
  assert.equal(prompt.kind, 'review'); assert.equal(prompt.partial, true); assert.equal(prompt.path, '/remote/backup');
  await click(view.root.findAll((node) => node.type === 'button' && node.props.children === 'Close')[0]);
  await task;
  assert.equal(f.extension.getSnapshot().prompts.length, 0);
});
for (const kind of ['password', 'passphrase', 'keyboardInteractive', 'host-key']) {
  test(`${kind} prompt sends the Host contract and clears transient secrets`, async (t) => {
    const f = fixture(t);
    f.extension.start(); await flush();
    const view = await mount(t, f.extension.Overlay, {}, f.desktop);
    await f.emit('interaction', { requestId: 'r1', hostId: 'c1', kind, fingerprint: 'SHA256:test', prompts: [{ prompt: 'Secret', echo: false }], value: 'NEVER_KEEP' });
    await flushEffects(() => null);
    f.inputs[0].value = 'PASSWORD';
    assert.doesNotMatch(JSON.stringify(f.extension.getSnapshot()), /PASSWORD|NEVER_KEEP/);
    await flushEffects(() => view.root.findByType('form').props.onSubmit({ preventDefault() {} }));
    const call = f.calls.find((item) => item.url.endsWith('/interaction'));
    assert.deepEqual(call.body, { requestId: 'r1', ...(kind === 'host-key' ? { trusted: true } : kind === 'keyboardInteractive' ? { responses: ['PASSWORD'] } : { value: 'PASSWORD' }) });
    assert.equal(f.inputs[0].value, '');
    assert.equal(f.extension.getSnapshot().prompts.length, 0);
  });
}
test('interaction-ended only removes the matching prompt and unmount clears input', async (t) => {
  const f = fixture(t); f.extension.start(); await flush();
  const view = await mount(t, f.extension.Overlay, {}, f.desktop);
  await f.emit('interaction', { requestId: 'r1', kind: 'password' });
  await f.emit('interaction-ended', { requestId: 'other' });
  await flushEffects(() => null);
  assert.equal(f.extension.getSnapshot().prompts.length, 1);
  f.inputs[0].value = 'SECRET';
  await view.unmount(); assert.equal(f.inputs[0].value, '');
  await f.emit('interaction-ended', { requestId: 'r1' });
  assert.equal(f.extension.getSnapshot().prompts.length, 0);
});
