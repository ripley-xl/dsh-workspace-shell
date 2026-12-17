// "Desktop sync" settings section. The page is deliberately a checkbox list:
// no package names to type, no YAML/JSON, and compatibility exclusions are just
// a read-only foldout that never raises an alert.

const DESKTOP_SYNC_TEXT = {
  zh: {
    nav: 'Desktop 同步',
    title: 'Desktop 同步',
    subtitle: 'Desktop 是唯一来源。插件与设置在 Desktop 修改后自动同步到远端 Web Host，需要时立即重启。',
    whitelist: '不同步到全部 Web 远端',
    whitelistHint: '勾选表示该插件整项不参与同步；取消勾选后恢复严格镜像。基础设施组件已锁定。',
    locked: '基础设施（锁定）',
    desktopOnly: '仅 Desktop',
    webOnly: '仅 Web',
    search: '搜索已有插件…',
    empty: '没有匹配的插件。',
    autoTag: '按 Desktop 自动同步',
    presetTag: '预置 Desktop 专属',
    incompatibleTag: '实测当前版本不可用',
    targets: '远端同步状态',
    noTargets: '连接远端后会自动对齐，无需手动操作。',
    synced: '已同步',
    pending: '待同步',
    syncing: '同步中…',
    attention: '需要处理',
    error: '同步出错',
    pluginsCount: (n) => `${n} 项插件变更`,
    configCount: (n) => `${n} 项配置`,
    prefCount: (n) => `${n} 项偏好`,
    lastSync: (value) => value ? `最近同步：${new Date(value).toLocaleString()}` : '尚未同步',
    loginHint: 'OAuth、订阅登录、Cookie 不会复制；相关账号需在远端单独登录一次。',
    retry: '重试同步',
    retried: '已请求重试同步。',
    autoExcluded: (n) => `自动排除项（${n}）`,
    autoExcludedHint: '仅记录可查看，不打扰、不计入待处理。机器专属值保留远端原值。',
    noExcluded: '暂无自动排除项。',
    loading: '正在读取同步状态…',
    loadFailed: '无法读取 Desktop 同步状态。',
    changed: '已更新不同步白名单。',
    actionFailed: '操作失败，请重试。',
    reasons: {
      'machine-specific': '机器专属值',
      'secret-or-credential': '凭据或秘密字段',
      'local-source': '本机路径或本机包源',
      'official': '随 DSH 安装的官方包',
      'desktop-only': '仅 Desktop',
      'rejected-by-host': '远端 Host 拒绝的配置项',
      'preserved-remote': '保留远端原值',
      'REMOTE_SYNC_CREDENTIAL_FAILED': 'API Key / Token 同步失败',
      'REMOTE_SYNC_INSTALL_FAILED': '插件安装失败',
      'REMOTE_SYNC_CONFIG_INVALID': '配置未通过远端校验',
      'DESKTOP_SYNC_FAILED': '同步暂时失败',
    },
    scopes: { config: '配置', preference: '偏好', plugin: '插件', apply: '应用', credential: '凭据' },
  },
  en: {
    nav: 'Desktop sync',
    title: 'Desktop sync',
    subtitle: 'Desktop is the only source. Plugins and settings changed there sync automatically to remote Web Hosts, restarting immediately when needed.',
    whitelist: 'Do not sync to any Web remote',
    whitelistHint: 'Checked plugins are exempt as a whole; clearing a check restores the strict mirror. Infrastructure is locked.',
    locked: 'Infrastructure (locked)',
    desktopOnly: 'Desktop only',
    webOnly: 'Web only',
    search: 'Search installed plugins…',
    empty: 'No matching plugins.',
    autoTag: 'Auto-sync from Desktop',
    presetTag: 'Desktop-only preset',
    incompatibleTag: 'Unavailable on target',
    targets: 'Remote sync status',
    noTargets: 'Connect a remote to align automatically.',
    synced: 'Synced', pending: 'Pending', syncing: 'Syncing…', attention: 'Needs attention', error: 'Sync error',
    pluginsCount: (n) => `${n} plugin changes`, configCount: (n) => `${n} config entries`, prefCount: (n) => `${n} preferences`,
    lastSync: (value) => value ? `Last sync: ${new Date(value).toLocaleString()}` : 'Not synced yet',
    loginHint: 'OAuth, subscription sign-ins and cookies are never copied; sign in once on each remote.',
    retry: 'Retry sync', retried: 'Retry requested.',
    autoExcluded: (n) => `Automatic exclusions (${n})`,
    autoExcludedHint: 'Read-only record, never an alert. Machine-specific values keep the remote value.',
    noExcluded: 'No automatic exclusions yet.',
    loading: 'Loading sync state…', loadFailed: 'Unable to read Desktop sync state.', changed: 'Exclusion whitelist updated.', actionFailed: 'Action failed, please retry.',
    reasons: {
      'machine-specific': 'machine-specific value', 'secret-or-credential': 'secret or credential', 'local-source': 'local path or package source',
      'official': 'official package', 'desktop-only': 'Desktop only', 'rejected-by-host': 'rejected by remote Host', 'preserved-remote': 'remote value preserved',
      'REMOTE_SYNC_CREDENTIAL_FAILED': 'API Key / token sync failed',
      'REMOTE_SYNC_INSTALL_FAILED': 'plugin install failed',
      'REMOTE_SYNC_CONFIG_INVALID': 'configuration validation failed',
      'DESKTOP_SYNC_FAILED': 'sync temporarily failed',
    },
    scopes: { config: 'Config', preference: 'Preference', plugin: 'Plugin', apply: 'Apply', credential: 'Credentials' },
  },
};

const DESKTOP_SYNC_CSS = `
.desktop-sync-page { color: inherit; max-width: 860px; margin: 0 auto; padding: 8px 4px 40px; font-size: 14px; line-height: 1.55; }
.desktop-sync-page h2 { font-size: 20px; margin: 0 0 6px; }
.desktop-sync-page h3 { font-size: 15px; margin: 0 0 4px; }
.desktop-sync-page p { margin: 0; color: inherit; opacity: .72; }
.desktop-sync-page .ds-sub { margin-bottom: 18px; }
.desktop-sync-page .ds-card { border: 1px solid rgba(127,127,127,.24); border-radius: 10px; padding: 14px 16px; margin: 12px 0; background: rgba(127,127,127,.055); }
.desktop-sync-page .ds-row { display: flex; align-items: center; gap: 10px; padding: 7px 2px; border-top: 1px solid rgba(127,127,127,.12); }
.desktop-sync-page .ds-row:first-of-type { border-top: 0; }
.desktop-sync-page .ds-row label { display: flex; align-items: center; gap: 9px; flex: 1; min-width: 0; cursor: pointer; }
.desktop-sync-page .ds-row.locked { opacity: .72; }
.desktop-sync-page .ds-name { display: flex; flex-direction: column; gap: 2px; min-width: 0; overflow-wrap: anywhere; }
.desktop-sync-page .ds-title { font-weight: 550; }
.desktop-sync-page .ds-package { font-size: 11px; font-weight: 400; line-height: 1.35; opacity: .58; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.desktop-sync-page .ds-badge { font-size: 11px; padding: 2px 7px; border-radius: 99px; background: rgba(127,127,127,.16); white-space: nowrap; opacity: .82; }
.desktop-sync-page .ds-badge.warn { background: rgba(210,150,50,.16); }
.desktop-sync-page .ds-search { box-sizing: border-box; width: 100%; margin: 8px 0 6px; padding: 8px 10px; border-radius: 8px; border: 1px solid rgba(127,127,127,.28); background: transparent; color: inherit; font: inherit; }
.desktop-sync-page input[type=checkbox] { width: 16px; height: 16px; accent-color: #4d8df7; }
.desktop-sync-page .ds-list { max-height: 330px; overflow: auto; margin-top: 6px; }
.desktop-sync-page .ds-target { border: 1px solid rgba(127,127,127,.2); border-radius: 10px; padding: 12px 14px; margin: 8px 0; background: rgba(127,127,127,.04); }
.desktop-sync-page .ds-target.focused { border-color: #4d8df7; box-shadow: 0 0 0 2px rgba(77,141,247,.18); }
.desktop-sync-page .ds-target-head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.desktop-sync-page .ds-target-head strong { font-size: 14px; }
.desktop-sync-page .ds-status { font-size: 12px; border-radius: 99px; padding: 2px 8px; background: rgba(127,127,127,.15); }
.desktop-sync-page .ds-status.synced { color: #3aa675; background: rgba(58,166,117,.14); }
.desktop-sync-page .ds-status.error, .desktop-sync-page .ds-status.attention { color: #c98732; background: rgba(201,135,50,.14); }
.desktop-sync-page .ds-meta { display: flex; gap: 12px; flex-wrap: wrap; margin-top: 5px; font-size: 12px; opacity: .72; }
.desktop-sync-page .ds-retry { margin-left: auto; border: 1px solid rgba(127,127,127,.3); background: transparent; color: inherit; border-radius: 7px; padding: 4px 10px; cursor: pointer; }
.desktop-sync-page .ds-excluded { margin-top: 14px; }
.desktop-sync-page summary { cursor: pointer; font-size: 12px; opacity: .72; }
.desktop-sync-page .ds-excluded-list { margin-top: 6px; font-size: 12px; opacity: .68; }
.desktop-sync-page .ds-excluded-item { padding: 3px 0; }
.desktop-sync-page .ds-notice { font-size: 12px; margin-top: 6px; opacity: .78; }
`;

function desktopSyncText(document) {
  return String(document?.documentElement?.lang ?? '').toLowerCase().startsWith('zh') ? DESKTOP_SYNC_TEXT.zh : DESKTOP_SYNC_TEXT.en;
}

export function createDesktopSyncSettings(React, { window, document }) {
  const h = React.createElement;
  let pendingFocusHostId = null;
  const request = async (path, body) => {
    const response = await window.fetch(`/api/ssh-remote/sync/${path}`, {
      method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin',
      headers: { accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    let value = null;
    try { value = await response.json(); } catch { /* fixed error below */ }
    if (!response.ok || value?.ok !== true) throw Object.assign(new Error('sync request failed'), { code: value?.error?.code ?? 'DESKTOP_SYNC_FAILED' });
    return value;
  };
  function DesktopSyncPage() {
    const copy = desktopSyncText(document);
    const isZh = copy === DESKTOP_SYNC_TEXT.zh;
    const [state, setState] = React.useState(null);
    const [error, setError] = React.useState(null);
    const [notice, setNotice] = React.useState(null);
    const [query, setQuery] = React.useState('');
    const [busy, setBusy] = React.useState(false);
    const [focusHost, setFocusHost] = React.useState(null);
    const alive = React.useRef(true);
    const rootRef = React.useRef(null);
    const refresh = React.useCallback(async () => {
      try { const next = await request('state'); if (alive.current) { setState(next); setError(null); } }
      catch { if (alive.current) setError(copy.loadFailed); }
    }, [copy]);
    React.useEffect(() => {
      alive.current = true;
      void refresh();
      const timer = window.setInterval(() => { if (document.visibilityState !== 'hidden') void refresh(); }, 1600);
      return () => { alive.current = false; window.clearInterval(timer); };
    }, [refresh]);
    React.useEffect(() => {
      if (!pendingFocusHostId) return;
      setFocusHost(pendingFocusHostId);
      pendingFocusHostId = null;
    }, []);
    React.useEffect(() => {
      if (!focusHost || !state || !rootRef.current?.querySelector) return;
      const selector = `[data-sync-target^="${focusHost.replace(/["\\]/gu, '\\$&')}:"]`;
      const card = rootRef.current.querySelector(selector);
      card?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
    }, [focusHost, state]);
    const act = async (action, message = copy.changed) => {
      if (busy) return;
      setBusy(true); setNotice(null);
      try { const next = await action(); if (alive.current && next?.ok) { setState(next); setError(null); setNotice(message); } }
      catch { if (alive.current) setNotice(copy.actionFailed); }
      finally { if (alive.current) setBusy(false); }
    };
    if (!state && error) return h('div', { className: 'desktop-sync-page', ref: rootRef }, h('h2', null, copy.title), h('p', null, error));
    if (!state) return h('div', { className: 'desktop-sync-page', ref: rootRef }, h('h2', null, copy.title), h('p', null, copy.loading));
    const plugins = Array.isArray(state.plugins) ? state.plugins : [];
    const locked = plugins.filter((plugin) => plugin.locked);
    const needle = query.trim().toLowerCase();
    const normal = plugins.filter((plugin) => !plugin.locked && (!needle
      || [plugin.name, plugin.title, plugin.titleEn].some((value) => typeof value === 'string' && value.toLowerCase().includes(needle))));
    const targets = Array.isArray(state.targets) ? state.targets : [];
    const statusLabel = (status) => copy[status] ?? status;
    const reasonText = (reason) => copy.reasons[reason] ?? reason;
    const localizedTitle = (plugin) => (isZh ? plugin.title ?? plugin.titleEn : plugin.titleEn ?? plugin.title) || plugin.name;
    const renderName = (plugin) => {
      const title = localizedTitle(plugin);
      return h('span', { className: 'ds-name' },
        h('span', { className: 'ds-title' }, title),
        title !== plugin.name ? h('span', { className: 'ds-package' }, plugin.name) : null);
    };
    return h('div', { className: 'desktop-sync-page', 'data-desktop-sync-page': '', ref: rootRef },
      h('style', null, DESKTOP_SYNC_CSS),
      h('h2', null, copy.title),
      h('p', { className: 'ds-sub' }, copy.subtitle),
      error ? h('p', { role: 'status' }, error) : null,
      h('section', { className: 'ds-card' },
        h('h3', null, copy.whitelist),
        h('p', null, copy.whitelistHint),
        h('div', { className: 'ds-list', 'data-sync-locked': '' }, locked.map((plugin) => h('div', { className: 'ds-row locked', key: plugin.name, 'data-sync-plugin': plugin.name },
          h('label', null,
            h('input', { type: 'checkbox', checked: true, disabled: true, readOnly: true, 'aria-label': `${plugin.name} ${plugin.platformOnly === 'desktop' ? copy.desktopOnly : copy.webOnly}` }),
            renderName(plugin)),
          h('span', { className: 'ds-badge' }, copy.locked),
          h('span', { className: 'ds-badge' }, plugin.platformOnly === 'web' ? copy.webOnly : copy.desktopOnly)))),
        h('input', { className: 'ds-search', type: 'search', placeholder: copy.search, 'aria-label': copy.search, value: query, onChange: (event) => setQuery(event.target.value) }),
        normal.length === 0 ? h('p', null, copy.empty) : h('div', { className: 'ds-list', 'data-sync-whitelist': '' }, normal.map((plugin) => h('div', { className: 'ds-row', key: plugin.name, 'data-sync-plugin': plugin.name, 'data-sync-checked': plugin.checked ? 'true' : 'false' },
          h('label', null,
            h('input', {
              type: 'checkbox', checked: plugin.checked === true, disabled: busy,
              'aria-label': `${copy.whitelist}: ${plugin.name}`,
              onChange: (event) => void act(async () => { const { checked } = event.target; const next = await request('whitelist', { name: plugin.name, checked }); if (checked !== next.whitelist.includes(plugin.name)) throw new Error('whitelist'); return next; }),
            }),
            renderName(plugin)),
          plugin.preset ? h('span', { className: 'ds-badge' }, copy.presetTag) : null,
          plugin.autoIncompatible ? h('span', { className: 'ds-badge warn' }, copy.incompatibleTag) : null,
          !plugin.checked ? h('span', { className: 'ds-badge' }, copy.autoTag) : null))),
        notice ? h('p', { className: 'ds-notice', role: 'status' }, notice) : null),
      h('section', { className: 'ds-card' },
        h('h3', null, copy.targets),
        targets.length === 0 ? h('p', null, copy.noTargets) : targets.map((target) => {
          const status = target.status ?? 'pending';
          const excluded = Array.isArray(target.autoExcluded) ? target.autoExcluded : [];
          const counts = target.counts ?? {};
          const attention = Array.isArray(target.attention) ? target.attention : [];
          return h('div', { className: `ds-target${focusHost === target.hostId ? ' focused' : ''}`, key: target.key, 'data-sync-target': target.key, 'data-sync-status': status, 'data-sync-focused': focusHost === target.hostId ? 'true' : 'false' },
            h('div', { className: 'ds-target-head' },
              h('strong', null, `${target.hostName ?? target.hostId} · ${target.profileId}`),
              h('span', { className: `ds-status ${status}` }, statusLabel(status)),
              h('button', { type: 'button', className: 'ds-retry', disabled: busy, onClick: () => void act(() => request('retry', { hostId: target.hostId }), copy.retried) }, copy.retry)),
            h('div', { className: 'ds-meta' },
              h('span', null, copy.lastSync(target.lastSyncAt)),
              counts.plugins ? h('span', null, copy.pluginsCount(counts.plugins)) : null,
              counts.config ? h('span', null, copy.configCount(counts.config)) : null,
              counts.preferences ? h('span', null, copy.prefCount(counts.preferences)) : null),
            attention.length ? h('p', { className: 'ds-notice' }, attention.map((item) => `${copy.scopes[item.scope] ?? item.scope}: ${reasonText(item.reason)}`).join(' · ')) : null,
            Array.isArray(target.autoIncompatible) && target.autoIncompatible.length ? h('p', { className: 'ds-notice' }, target.autoIncompatible.map((item) => `${item.name}@${item.version}：${copy.incompatibleTag}`).join(' · ')) : null,
            h('p', { className: 'ds-notice' }, copy.loginHint),
            h('details', { className: 'ds-excluded' },
              h('summary', null, copy.autoExcluded(excluded.length)),
              excluded.length === 0 ? h('p', { className: 'ds-notice' }, copy.noExcluded) : h('div', { className: 'ds-excluded-list' },
                h('p', null, copy.autoExcludedHint),
                excluded.map((item, index) => h('div', { key: `${item.scope}:${item.target}:${item.field}:${index}`, className: 'ds-excluded-item' },
                  `${copy.scopes[item.scope] ?? item.scope} · ${item.target ?? ''}${item.field ? ` · ${item.field}` : ''} · ${reasonText(item.reason)}`)))));
        })));
  }
  const rememberHost = (hostId) => {
    pendingFocusHostId = typeof hostId === 'string' && /^[A-Za-z0-9._:-]{1,128}$/u.test(hostId) ? hostId : null;
  };
  return { DesktopSyncPage, rememberHost, label: () => desktopSyncText(document).nav };
}

/**
 * Opens the settings shell at one section without registering in the
 * single-occupant `settings.launcher` slot. DSH keeps the live settings store
 * on its `sidebar.settings` slot entry; its `create()` returns the mounted
 * instance whose actions are the same ones the Settings UI uses.
 */
export function openSettingsSection(slots, id = 'desktop-sync') {
  try {
    const entries = typeof slots?.entries === 'function' ? slots.entries('sidebar.settings') : null;
    const store = entries?.[0]?.options?.store;
    const instance = typeof store?.create === 'function' ? store.create() : store;
    const actions = instance?.actions ?? store?.actions;
    if (typeof actions?.openSection === 'function') {
      actions.openSection(id);
      return true;
    }
    if (typeof actions?.open === 'function') {
      actions.open(id);
      return true;
    }
  } catch { /* settings store unavailable: the launcher shortcut is best effort */ }
  return false;
}
