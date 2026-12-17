import assert from 'node:assert/strict';
import test from 'node:test';

import { React, act, flushEffects, mount } from './react-harness.mjs';
import { createDesktopSyncSettings } from '../../../packages/shell/src/ssh-client/settings-page.js';

const text = (node) => {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  return (node?.children ?? []).map(text).join('');
};

function state() {
  return {
    ok: true,
    whitelist: ['dsh-codex-cua', 'dsh-pet', '@xmanrui/dsh-im'],
    locked: ['dsh-workspace-shell', 'dsh-workspace-guest'],
    presets: ['dsh-codex-cua', 'dsh-pet', '@xmanrui/dsh-im'],
    plugins: [
      { name: 'dsh-workspace-shell', title: '工作区与 SSH 远程', titleEn: 'Workspace & SSH Remote', group: 'locked-desktop', locked: true, checked: true, preset: false, platformOnly: 'desktop', autoIncompatible: false },
      { name: 'dsh-workspace-guest', title: '远端工作区 Guest', titleEn: 'Remote Workspace Guest', group: 'locked-target', locked: true, checked: true, preset: false, platformOnly: 'web', autoIncompatible: false },
      { name: 'dsh-codex-cua', title: 'Computer Use 桌面操作', titleEn: 'Computer Use', group: 'third-party', locked: false, checked: true, preset: true, platformOnly: null, autoIncompatible: false },
      { name: 'dsh-pet', title: '桌面宠物', titleEn: 'Desktop Pet', group: 'third-party', locked: false, checked: true, preset: true, platformOnly: null, autoIncompatible: false },
      { name: 'dsh-ok', title: '好用插件', titleEn: 'Nice Plugin', group: 'third-party', locked: false, checked: false, preset: false, platformOnly: null, autoIncompatible: false },
      { name: 'dsh-broken', title: '损坏插件', titleEn: 'Broken Plugin', group: 'third-party', locked: false, checked: false, preset: false, platformOnly: null, autoIncompatible: true },
    ],
    targets: [{
      key: 'host-1:web', hostId: 'host-1', hostName: 'anydev', profileId: 'web', status: 'synced',
      lastSyncAt: '2026-12-16T08:00:00.000Z', lastError: null,
      counts: { plugins: 2, config: 1, preferences: 1 },
      needsLogin: [], attention: [],
      autoIncompatible: [{ name: 'dsh-broken', version: '1.0.0', reason: 'REMOTE_SYNC_INSTALL_FAILED' }],
      autoExcluded: [
        { scope: 'config', target: 'dsh-local', field: 'cwd', reason: 'machine-specific', detail: 'cwd' },
        { scope: 'preference', target: 'profiles/web/.dsh-ok-user.json', field: 'apiKey', reason: 'secret-or-credential' },
      ],
    }],
  };
}

function harness() {
  let current = state();
  const calls = [];
  const win = new EventTarget();
  win.fetch = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, body });
    if (url === '/api/ssh-remote/sync/state') return { ok: true, status: 200, async json() { return current; } };
    if (url === '/api/ssh-remote/sync/whitelist') {
      const next = structuredClone(current);
      const set = new Set(next.whitelist);
      if (body.checked) set.add(body.name); else set.delete(body.name);
      next.whitelist = [...set].sort();
      next.plugins = next.plugins.map((plugin) => plugin.locked ? plugin : { ...plugin, checked: set.has(plugin.name) });
      current = next;
      return { ok: true, status: 200, async json() { return current; } };
    }
    if (url === '/api/ssh-remote/sync/retry') {
      const next = structuredClone(current);
      next.targets[0].status = 'pending';
      current = next;
      return { ok: true, status: 200, async json() { return current; } };
    }
    return { ok: false, status: 404, async json() { return { ok: false }; } };
  };
  win.setInterval = (fn, ms) => setInterval(fn, ms);
  win.clearInterval = (id) => clearInterval(id);
  const document = { documentElement: { lang: 'zh-CN' }, visibilityState: 'visible' };
  return { win, document, calls, current: () => current };
}

test('Desktop sync settings is a click-only global whitelist with locked infrastructure and safe diagnostics', async (t) => {
  const h = harness();
  const { DesktopSyncPage } = createDesktopSyncSettings(React, { window: h.win, document: h.document });
  const app = await mount(t, DesktopSyncPage, {});
  await flushEffects(() => {});
  const rendered = text(app.toJSON());
  assert.match(rendered, /Desktop 同步/u);
  assert.match(rendered, /Desktop 是唯一来源/u);
  assert.match(rendered, /不同步到全部 Web 远端/u);
  assert.equal(h.calls[0].url, '/api/ssh-remote/sync/state');
  assert.equal(h.calls[0].method, 'GET');
  const checkboxes = app.root.findAll((node) => node.type === 'input' && node.props.type === 'checkbox');
  const locked = checkboxes.filter((node) => node.props.disabled === true);
  assert.equal(locked.length, 2, 'desktop shell and web guest are locked read-only rows');
  assert.deepEqual(locked.map((node) => node.props['aria-label']), [
    'dsh-workspace-shell 仅 Desktop', 'dsh-workspace-guest 仅 Web',
  ]);
  const byName = (name) => app.root.findAll((node) => node.type === 'input' && node.props.type === 'checkbox' && node.props['aria-label']?.includes(name))[0];
  assert.equal(byName('dsh-pet').props.checked, true);
  assert.equal(byName('dsh-ok').props.checked, false);
  assert.equal(byName('dsh-broken').props.checked, false);
  assert.equal(app.root.findAll((node) => node.type === 'textarea').length, 0);
  assert.equal(app.root.findAll((node) => node.type === 'input' && node.props.type === 'text').length, 0, 'no package-name entry');
  assert.match(rendered, /实测当前版本不可用/u);
  assert.match(rendered, /自动排除项（2）/u);
  assert.match(rendered, /配置 · dsh-local · cwd · 机器专属值/u);
  assert.match(rendered, /偏好 · profiles\/web\/\.dsh-ok-user\.json · apiKey · 凭据或秘密字段/u);
  assert.equal(rendered.includes('/Users/'), false, 'raw local path values are not shown');
  assert.equal(rendered.includes('API_KEY_VALUE'), false);
  assert.match(rendered, /已同步/u);
  assert.equal(app.root.findAll((node) => node.props?.['data-sync-status'] === 'synced').length, 1);
  const detailsButton = app.root.find((node) => node.type === 'button' && text(node).startsWith('自动排除项（2）'));
  assert.equal(detailsButton.props['aria-expanded'], 'false');
  await act(async () => { detailsButton.props.onClick(); });
  assert.equal(detailsButton.props['aria-expanded'], 'true');
  const details = app.root.find((node) => String(node.props?.className ?? '').includes('exclusions details'));
  assert.match(details.props.className, / open/u);
  const style = app.root.find((node) => node.type === 'style');
  assert.match(text(style), /\.details\.open \.details-panel\s*\{[^}]*grid-template-rows:\s*1fr/u, 'the expanded panel must actually open');
  // Toggle dsh-pet off: unchecked means it returns to the synced set.
  await act(async () => { byName('dsh-pet').props.onChange({ target: { checked: false } }); });
  const posted = h.calls.find((call) => call.url === '/api/ssh-remote/sync/whitelist');
  assert.deepEqual(posted, { url: '/api/ssh-remote/sync/whitelist', method: 'POST', body: { name: 'dsh-pet', checked: false } });
  assert.equal(byName('dsh-pet').props.checked, false);
  assert.match(text(app.toJSON()), /已恢复自动同步：「桌面宠物」/u, 'saving success shows a lightweight toast');
  const retry = app.root.find((node) => node.type === 'button' && text(node) === '重试同步');
  await act(async () => { retry.props.onClick(); });
  assert.ok(h.calls.some((call) => call.url === '/api/ssh-remote/sync/retry' && call.body.hostId === 'host-1'));
});

test('the launcher shortcut remembers its host so the Desktop sync page focuses the matching target', async (t) => {
  const h = harness();
  const settings = createDesktopSyncSettings(React, { window: h.win, document: h.document });
  settings.rememberHost('host-1');
  const app = await mount(t, settings.DesktopSyncPage, {});
  await flushEffects(() => {});
  await flushEffects(() => {});
  const card = app.root.findAll((node) => node.props?.['data-sync-target'] === 'host-1:web')[0];
  assert.ok(card);
  assert.equal(card.props['data-sync-focused'], 'true');
});

test('the whitelist shows localized names with package names and searches both languages', async (t) => {
  const h = harness();
  const { DesktopSyncPage } = createDesktopSyncSettings(React, { window: h.win, document: h.document });
  const app = await mount(t, DesktopSyncPage, {});
  await flushEffects(() => {});
  const rendered = text(app.toJSON());
  for (const [title, packageName] of [
    ['工作区与 SSH 远程', 'dsh-workspace-shell'], ['远端工作区 Guest', 'dsh-workspace-guest'],
    ['Computer Use 桌面操作', 'dsh-codex-cua'], ['桌面宠物', 'dsh-pet'], ['好用插件', 'dsh-ok'], ['损坏插件', 'dsh-broken'],
  ]) {
    assert.ok(rendered.includes(title), `missing localized title ${title}`);
    assert.ok(rendered.includes(packageName), `missing package name ${packageName}`);
  }
  const rows = () => app.root.findAll((node) => node.props?.['data-sync-plugin'] && !String(node.props.className).includes('locked') && node.props['data-sync-filtered'] === 'false');
  assert.deepEqual(rows().map((node) => node.props['data-sync-plugin']).sort(), ['dsh-broken', 'dsh-codex-cua', 'dsh-ok', 'dsh-pet']);
  const search = app.root.find((node) => node.type === 'input' && node.props.type === 'search');
  await act(async () => { search.props.onChange({ target: { value: '宠物' } }); });
  assert.deepEqual(rows().map((node) => node.props['data-sync-plugin']), ['dsh-pet']);
  await act(async () => { search.props.onChange({ target: { value: 'dsh-ok' } }); });
  assert.deepEqual(rows().map((node) => node.props['data-sync-plugin']), ['dsh-ok']);
  await act(async () => { search.props.onChange({ target: { value: 'nice plugin' } }); });
  assert.deepEqual(rows().map((node) => node.props['data-sync-plugin']), ['dsh-ok']);
  await act(async () => { search.props.onChange({ target: { value: 'no-such-plugin' } }); });
  assert.deepEqual(rows(), []);
  const emptyState = app.root.find((node) => String(node.props?.className ?? '').includes('empty-state'));
  assert.match(emptyState.props.className, /show/u);

  const english = harness();
  english.document.documentElement.lang = 'en-US';
  const englishPage = createDesktopSyncSettings(React, { window: english.win, document: english.document });
  const enApp = await mount(t, englishPage.DesktopSyncPage, {});
  await flushEffects(() => {});
  const enRendered = text(enApp.toJSON());
  assert.match(enRendered, /Desktop Pet/u);
  assert.match(enRendered, /dsh-pet/u);
  assert.match(enRendered, /Remote Workspace Guest/u);
  assert.match(enRendered, /dsh-workspace-guest/u);
});
