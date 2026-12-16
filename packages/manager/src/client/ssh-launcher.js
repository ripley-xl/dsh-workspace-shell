// The SSH section of the local workspace launcher: the main component lives
// here, its dictionaries in launcher/messages.js, its payload normalization in
// launcher/normalize.js and its presentation primitives in
// launcher/components.js. The client bundle concatenates all four in that
// order (scripts/build-manager-client.mjs).
//
// createSshLauncher(React, deps) returns { SshLauncher, css }.
// deps.api(path, input, signal) is the only way this module reaches the network:
//   GET /status ; GET|POST /ssh-hosts ; POST /hosts {action:'upsert'|'remove'} ;
//   POST /connect | /disconnect ; POST /web/list {hostId} ; POST /web/open {hostId, profileId} ;
//   POST /web/stop {hostId, instanceId} ;
//   POST /ports {hostId, action:'add'|'remove', ...}.
// deps may also carry onOpenWeb(host, url), onStopWeb(host, instanceId) and
// notify({level, message}); the same three can be passed per mount instead.
//
// The authenticated Web URL returned by /web/open is validated as a
// loopback URL and passed straight to onOpenWeb. It never enters component state,
// aria/document text, tracks or notices; errors are reduced to safe codes.

import { messages } from './launcher/messages.js';
import { createComponents, buildCss } from './launcher/components.js';
import { CONNECTED_PHASES, object, firstString, token, safeError, payload, normalizePorts, normalizeConnection, isNewerVersion, normalizeStatus, normalizeWebList, normalizeSshHosts, filterSshHosts, loopbackUrl, validatePortDraft, statusTextFor, phaseText, hostStateText, portStateText, emptyDetail, normalizeDiscovered, normalizeOpenProgress, profileRows, publicHost } from './launcher/normalize.js';
export function createSshLauncher(React, deps = {}) {
  if (!React || typeof React.createElement !== 'function') throw new TypeError('createSshLauncher requires React.');
  const apiRaw = deps.api;
  if (typeof apiRaw !== 'function') throw new TypeError('createSshLauncher requires an api(path, input, signal) dependency.');
  const { createElement: h, useEffect, useId, useMemo, useRef, useState } = React;
  const injectedDocument = deps.document ?? globalThis.document ?? null;
  const { Button, Field, Notice, MoreMenu, Dialog, ConfirmPanel } = createComponents(React, injectedDocument);
  const openingButtonKey = (progress, active) => active && progress?.phase ? `openingButton_${progress.phase}` : active ? 'opening' : 'newTab';
  const openingProgressText = (progress, t) => {
    if (!progress) return '';
    if (progress.phase === 'checking') return t('openingProgress_checking', progress.toVersion || '', progress.targetGuestVersion || '');
    if (progress.phase === 'installing') return t('openingProgress_installing', progress.fromVersion || '', progress.toVersion || '—');
    if (progress.phase === 'installing_guest') return t('openingProgress_installing_guest', progress.fromVersion || '', progress.toVersion || '—');
    if (progress.phase === 'restarting') return t('openingProgress_restarting', progress.toVersion || progress.version || '—', progress.guestVersion || progress.targetGuestVersion || '');
    if (progress.phase === 'starting') return t('openingProgress_starting', progress.version || progress.toVersion || '—', progress.guestVersion || progress.targetGuestVersion || '');
    return t('openingProgress_opening');
  };
  // Optional integration callbacks may be supplied on the factory deps or per mount.
  const depsCallbacks = {
    onOpenWeb: typeof deps.onOpenWeb === 'function' ? deps.onOpenWeb : null,
    onStopWeb: typeof deps.onStopWeb === 'function' ? deps.onStopWeb : null,
    notify: typeof deps.notify === 'function' ? deps.notify : null,
  };

  // ---------------------------------------------------------------------------
  // Connection list

  function AutoConnectSwitch({ connection, busy, onToggle, t }) {
    return h('input', {
      type: 'checkbox', role: 'switch', className: 'wsh-ssh-switch',
      checked: connection.autoConnect, 'aria-checked': connection.autoConnect,
      'aria-label': `${t('autoConnect')}: ${connection.name}`,
      title: t('autoConnectHint'), disabled: Boolean(busy),
      onChange: (event) => onToggle(connection, event.target.checked === true),
    });
  }

  function ConnectionRow({ connection, selected, busy, hostCount, notice, onDismissNotice, menuOpen, menuItems, menuFocus, registerFocus, onKeyDown, onSelect, onOpenMenu, onCloseMenu, onToggleAutoConnect, t }) {
    const connected = CONNECTED_PHASES.has(connection.phase);
    return h('li', { className: 'wsh-ssh-connection', 'data-selected': selected ? 'true' : undefined },
      h('div', { className: 'wsh-ssh-connection-main' },
        h('button', {
          type: 'button', className: 'wsh-ssh-connection-select', 'aria-current': selected ? 'true' : undefined,
          'aria-label': connection.name, ref: (node) => { registerFocus?.(connection.id, node); },
          onClick: () => onSelect(connection), onKeyDown: (event) => onKeyDown?.(event, connection),
        },
        h('span', { className: 'wsh-ssh-dot', 'data-state': connected ? 'connected' : 'idle', 'aria-hidden': 'true' }),
        h('span', { className: 'wsh-ssh-connection-text' },
          h('strong', null, connection.name),
          h('span', { className: 'wsh-ssh-connection-meta' },
            `${t(connected ? 'connected' : 'disconnected')} · ${t('hostCountUnit')} ${hostCount === null ? '—' : hostCount}`),
          h('span', { className: 'wsh-ssh-connection-alias' }, connection.hostAlias || connection.id))),
        h(AutoConnectSwitch, { connection, busy: Boolean(busy), onToggle: onToggleAutoConnect, t })),
      h('div', { className: 'wsh-ssh-connection-actions' },
        h('button', {
          type: 'button', className: 'wsh-ssh-more', 'aria-label': `${t('menu')}: ${connection.name}`,
          'aria-haspopup': 'menu', 'aria-expanded': menuOpen ? true : false, disabled: Boolean(busy),
          onClick: (event) => onOpenMenu(connection, event?.currentTarget ?? null),
        }, '⋯'),
        menuOpen ? h(MoreMenu, {
          label: `${t('menu')}: ${connection.name}`, items: menuItems,
          onClose: onCloseMenu, getFocusTarget: menuFocus,
        }) : null),
      notice ? h(Notice, { notice, onDismiss: onDismissNotice, t }) : null);
  }

  function ConnectionList({ connections, selectedId, loading, error, stale, rowBusy, busyAny, hostCounts, notices, onDismissNotice, menuOpen, menuItems, menuFocus, onCloseMenu, onSelect, onOpenMenu, onToggleAutoConnect, onAdd, onRefresh, onDismiss, t }) {
    const focusRefs = useRef(new Map());
    const registerFocus = (id, node) => { if (node) focusRefs.current.set(id, node); else focusRefs.current.delete(id); };
    const onKeyDown = (event, connection) => {
      const index = connections.findIndex((item) => item.id === connection.id);
      if (index < 0) return;
      let next;
      if (event.key === 'ArrowDown') next = (index + 1) % connections.length;
      else if (event.key === 'ArrowUp') next = (index + connections.length - 1) % connections.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = connections.length - 1;
      else return;
      event.preventDefault?.();
      const target = connections[next];
      if (!target) return;
      onSelect(target);
      focusRefs.current.get(target.id)?.focus?.({ preventScroll: true });
    };
    return h('aside', { className: 'wsh-ssh-sidebar', 'aria-label': t('connections') },
      h('header', { className: 'wsh-ssh-sidebar-header' },
        h('div', null, h('h2', null, t('connections')), h('p', { className: 'wsh-ssh-muted' }, t('subtitle'))),
        h('div', { className: 'wsh-ssh-sidebar-actions' },
          h(Button, { onClick: onRefresh, disabled: loading || busyAny(), title: t('refresh'), 'aria-busy': loading || undefined }, t('refresh')),
          h(Button, { kind: 'primary', onClick: onAdd, disabled: busyAny() }, t('add')))),
      h(Notice, { notice: error, onDismiss, t }),
      stale ? h('p', { className: 'wsh-ssh-status', role: 'status' }, t('statusStale')) : null,
      loading && !connections.length ? h('p', { className: 'wsh-ssh-status', role: 'status' }, t('loading')) : null,
      connections.length
        ? h('ul', { className: 'wsh-ssh-connections' }, connections.map((connection) => h(ConnectionRow, {
          key: connection.id, connection, selected: connection.id === selectedId, busy: rowBusy(connection.id),
          hostCount: hostCounts?.[connection.id] ?? null,
          registerFocus, onKeyDown,
          notice: connection.id === selectedId ? null : notices?.[`host:${connection.id}`] ?? null,
          onDismissNotice: () => onDismissNotice(connection.id),
          menuOpen: menuOpen === connection.id, menuItems, menuFocus,
          onSelect, onOpenMenu, onCloseMenu, onToggleAutoConnect, t,
        })))
        : !loading ? h('div', { className: 'wsh-ssh-empty', role: 'status' },
          error ? h('p', null, t('statusFailed')) : h(React.Fragment, null,
            h('strong', null, t('noConnections')), h('p', { className: 'wsh-ssh-muted' }, t('noConnectionsHint'))),
          error ? h(Button, { onClick: onRefresh }, t('retry')) : h(Button, { kind: 'primary', onClick: onAdd }, t('add'))) : null);
  }

  // ---------------------------------------------------------------------------
  // Detail pane

  // The connection switch is the only way to connect or refresh: while a
  // connection is being established this header offers just the cancel action.
  function DetailHeader({ connection, detail, operation, onCancel, onDismiss, t }) {
    const connected = detail.connected || CONNECTED_PHASES.has(connection.phase);
    const connecting = operation === 'connect' || operation === 'restart';
    return h('header', { className: 'wsh-ssh-detail-header' },
      h('div', { className: 'wsh-ssh-detail-heading' },
        h('div', { className: 'wsh-ssh-detail-title' },
          h('h2', null, connection.name),
          h('code', null, connection.hostAlias || connection.id),
          h('span', { className: 'wsh-ssh-state' },
            h('span', { className: 'wsh-ssh-dot', 'data-state': connected ? 'connected' : 'idle', 'aria-hidden': 'true' }),
            phaseText(t, connection.phase))),
        connecting
          ? h('div', { className: 'wsh-ssh-actions' }, h(Button, { onClick: onCancel, title: t('cancel') }, t('cancel')))
          : null),
      h(Notice, { notice: detail.error, onDismiss, t }),
      detail.stale ? h('p', { className: 'wsh-ssh-status', role: 'status' }, t('detailStale')) : null);
  }

  function hostActions(profile, host, detail, busy, t) {
    const blocked = { new: '', stop: '' };
    if (profile.web === false) blocked.new = 'disabledNotWeb';
    else if (host?.state === 'starting') blocked.new = 'disabledStarting';
    else if (host?.state === 'stopping') blocked.new = 'disabledStopping';
    else if (host?.state === 'offline') blocked.new = 'disabledOffline';
    if (!host?.instanceId) blocked.stop = 'disabledNoInstance';
    else if (!detail.connected) blocked.stop = 'disabledDisconnected';
    else if (host.state === 'starting') blocked.stop = 'disabledStarting';
    else if (host.state === 'stopping') blocked.stop = 'disabledStopping';
    else if (host.state === 'offline') blocked.stop = 'disabledOffline';
    if (busy) {
      if (!blocked.new) blocked.new = 'busy';
      if (!blocked.stop) blocked.stop = 'busy';
    }
    return {
      newDisabled: Boolean(blocked.new), stopDisabled: Boolean(blocked.stop),
      newHint: t(blocked.new || 'newTab'), stopHint: t(blocked.stop || 'stop'),
    };
  }

  function ProfileRow({ profile, host, detail, views, busy, syncing, restarting, operation, openProgress, onOpen, onStop, onUpgrade, onApprove, onRestartDiscovered, onSyncDiscovered, t }) {
    const actions = hostActions(profile, host, detail, Boolean(busy), t);
    const opening = operation === `open:${profile.id}`;
    const stopping = operation === `stop:${profile.id}`;
    const state = hostStateText(t, host?.state ?? 'idle');
    const source = t('source_' + detail.profilesSource);
    const upgrade = host?.upgrade ?? null;
    const upgrading = upgrade?.phase === 'running';
    const hasNewRuntime = Boolean(host?.instanceId) && isNewerVersion(host?.latestDshVersion, host?.dshVersion);
    const hasNewPlugins = host?.pluginsUpgradable === true;
    const showUpgrade = upgrading || Boolean(upgrade) || hasNewRuntime || hasNewPlugins;
    const stepText = upgrading ? t(`upgradeStep_${upgrade.step ?? 'runtime'}`) : t('upgrade');
    const approvals = Array.isArray(host?.buildApprovals) ? host.buildApprovals : [];
    const approvalNames = [...new Set(approvals.flatMap((entry) => entry.builds))];
    return h('li', { className: 'wsh-ssh-host', 'data-state': host?.state ?? 'idle' },
      h('div', { className: 'wsh-ssh-host-text' },
        h('strong', null, profile.name || host?.profileName || profile.id),
        h('span', { className: 'wsh-ssh-host-meta' },
          h('span', null, `${t('source')}: ${source}`),
          h('span', null, `${t('state')}: ${state}`),
          h('span', null, `${t('dshVersion')}: ${host?.dshVersion || '—'}`),
          h('span', null, `${views} ${t('viewsUnit')}`)),
        h('code', { className: 'wsh-ssh-host-id' }, profile.id),
        host?.error ? h('span', { className: 'wsh-ssh-error-text' }, statusTextFor(t, host.error.code)) : null,
        upgrade?.error ? h('span', { className: 'wsh-ssh-error-text', role: 'alert' }, statusTextFor(t, upgrade.error.code)) : null,
        approvalNames.length
          ? h('span', { className: 'wsh-ssh-build-approval', 'data-build-approval': '' },
            h('span', { className: 'wsh-ssh-error-text' }, `${t('buildApprovalPending')}${approvalNames.join(', ')}`),
            h(Button, {
              onClick: () => onApprove?.(profile),
              disabled: upgrading || Boolean(busy),
              'data-launcher-action': 'approve-builds',
            }, t('approveBuilds')))
          : null),
      h('div', { className: 'wsh-ssh-host-actions' },
        host?.instanceId ? h(Button, {
          onClick: () => onRestartDiscovered?.({ instanceId: host.instanceId, profileId: profile.id, pid: host.pid ?? null, port: host.port ?? null }),
          disabled: Boolean(busy), 'data-launcher-action': 'restart-host',
          'aria-busy': restarting || undefined,
        }, t(restarting ? 'operation_restart' : 'discoveredRestart')) : null,
        // Aligned Hosts have nothing to sync; only show the action when the
        // server reports installable plugins or patch entries.
        host?.instanceId && host.syncPending === true ? h(Button, {
          onClick: () => onSyncDiscovered?.({ instanceId: host.instanceId, profileId: profile.id, pid: host.pid ?? null, port: host.port ?? null }),
          disabled: Boolean(busy), 'data-launcher-action': 'sync-host',
          'aria-busy': syncing || undefined,
        }, t(syncing ? 'operation_sync' : 'discoveredSync')) : null,
        showUpgrade ? h(Button, {
          onClick: () => onUpgrade?.(profile),
          disabled: upgrading || Boolean(busy),
          title: upgrading ? stepText : t('upgradeHint'),
          'aria-busy': upgrading || undefined,
        }, stepText) : null,
        h(Button, { onClick: () => onOpen(profile), disabled: actions.newDisabled, title: actions.newHint }, t(openingButtonKey(openProgress, opening))),
        h(Button, { kind: 'danger', onClick: () => onStop(host), disabled: actions.stopDisabled, title: actions.stopHint }, t(stopping ? 'operation_stop' : 'stop'))));
  }

  function DetailPane({ connection, detail, loading, busy, operation, openProgress, viewMap, notice, onDismissNotice, onCancel, onOpen, onStop, onUpgrade, onApprove, onOpenDiscovered, onRestartDiscovered, onSyncDiscovered, onStopDiscovered, onDismiss, t }) {
    if (!connection) {
      return h('section', { className: 'wsh-ssh-detail wsh-ssh-empty', role: 'status' },
        h('strong', null, t('noConnections')), h('p', { className: 'wsh-ssh-muted' }, t('noConnectionsHint')));
    }
    const rows = profileRows(detail);
    const cards = detail.discovered ?? [];
    const viewsFor = (profileId, host) => {
      const fromProps = Number(viewMap?.[`${connection.id}:${profileId}`]);
      if (Number.isSafeInteger(fromProps) && fromProps >= 0) return fromProps;
      return host?.views ?? 0;
    };
    // A row-level restart or sync shows its own progress on its own button.
    const restarting = operation === `restart:${connection.id}`;
    const syncing = operation === `sync:${connection.id}`;
    // Every Host on this machine is card-reported now, so one list is enough:
    // declared profiles first, then running Hosts that have no profile row.
    const profileNodes = rows.map(({ profile, host }) => h(ProfileRow, {
      key: profile.id, profile, host, detail, views: viewsFor(profile.id, host), busy, syncing, restarting, operation, openProgress,
      onOpen, onStop, onUpgrade, onApprove, onRestartDiscovered, onSyncDiscovered, t,
    }));
    const cardNodes = cards.map((card) => {
      const opening = operation === `open-card:${card.instanceId}`;
      const openLabel = t(opening ? openingButtonKey(openProgress, true) : 'discoveredOpen');
      return h('li', {
        key: card.instanceId, className: 'wsh-ssh-host wsh-ssh-discovered-row', 'data-discovered-instance': card.instanceId,
      },
        h('div', { className: 'wsh-ssh-host-main' },
          h('strong', { className: 'wsh-ssh-host-title' }, card.profileId || card.instanceId.slice(0, 8)),
          h('span', { className: 'wsh-ssh-muted' }, ` · ${t('discoveredMeta', card.pid ?? '—', card.port ?? '—')}`)),
        h('div', { className: 'wsh-ssh-host-actions' },
          h(Button, { onClick: () => onOpenDiscovered?.(card), disabled: Boolean(busy), 'data-launcher-action': 'open-discovered', 'aria-busy': opening || undefined }, openLabel),
          h(Button, { onClick: () => onRestartDiscovered?.(card), disabled: Boolean(busy), 'data-launcher-action': 'restart-discovered', 'aria-busy': restarting || undefined }, t(restarting ? 'operation_restart' : 'discoveredRestart')),
          h(Button, { onClick: () => onSyncDiscovered?.(card), disabled: Boolean(busy), 'data-launcher-action': 'sync-discovered', 'aria-busy': syncing || undefined }, t(syncing ? 'operation_sync' : 'discoveredSync')),
          h(Button, { kind: 'danger', onClick: () => onStopDiscovered?.(card), disabled: Boolean(busy), 'data-launcher-action': 'stop-discovered' }, t('discoveredStop'))));
    });
    const anyRow = profileNodes.length + cardNodes.length > 0;
    return h('section', { className: 'wsh-ssh-detail', 'aria-label': `${t('hostsTitle')}: ${connection.name}` },
      h(DetailHeader, { connection, detail, operation, onCancel, onDismiss, t }),
      h(Notice, { notice, onDismiss: onDismissNotice, t }),
      openProgress ? h('p', { className: 'wsh-ssh-progress', role: 'status', 'aria-live': 'polite', 'data-progress-phase': openProgress.phase }, openingProgressText(openProgress, t)) : null,
      loading && !anyRow ? h('p', { className: 'wsh-ssh-status', role: 'status' }, t('loadingHosts')) : null,
      anyRow
        ? h('ul', { className: 'wsh-ssh-hosts', 'aria-label': t('hostsTitle') }, profileNodes, cardNodes)
        : !loading ? h('div', { className: 'wsh-ssh-empty', role: 'status' },
          h('strong', null, t('emptyProfiles')),
          h('p', { className: 'wsh-ssh-muted' }, t('emptyProfilesHint'))) : null);
  }

  // ---------------------------------------------------------------------------
  // Settings dialog: safe connection fields and port forwards with a kept draft.

  function SettingsDialog({ connection, busy, onClose, onPortAction, ports, notices, t }) {
    const [draft, setDraft] = useState(() => ({ remoteHost: '127.0.0.1', remotePort: '', localPort: '' }));
    const [errors, setErrors] = useState({});
    const [lastError, setLastError] = useState(null);
    const submitting = useRef(false);
    const alive = useRef(true);
    useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
    const submit = (event) => {
      event.preventDefault();
      if (busy || submitting.current) return;
      const validation = validatePortDraft(draft);
      setErrors(validation.errors);
      if (!validation.valid) return;
      submitting.current = true;
      Promise.resolve(onPortAction(connection, 'add', validation.forward)).then((result) => {
        if (!alive.current) return;
        if (result?.ok) {
          setDraft({ remoteHost: '127.0.0.1', remotePort: '', localPort: '' });
          setErrors({});
          setLastError(null);
        } else {
          setLastError({ kind: 'error', code: result?.error?.code ?? 'TUNNEL_FAILED' });
        }
      }, (cause) => {
        if (alive.current) setLastError({ kind: 'error', code: safeError(cause).code });
      }).finally(() => { submitting.current = false; });
    };
    const facts = [
      [t('displayName'), connection.name], [t('hostAlias'), connection.hostAlias || '—'],
      [t('resolvedHost'), connection.hostName || '—'], [t('port'), connection.port ? String(connection.port) : '—'],
      [t('user'), connection.user || '—'],
      [t('identityFile'), connection.identityFiles.length ? connection.identityFiles.join(', ') : '—'],
      [t('remoteVersion'), connection.remoteVersion || '—'], [t('instance'), connection.instanceId || '—'],
      [t('connectionState'), phaseText(t, connection.phase)],
    ];
    return h(Dialog, { title: `${t('settingsTitle')}: ${connection.name}`, onClose, busy, t },
      h('p', { className: 'wsh-ssh-muted' }, t('settingsHint')),
      h('dl', { className: 'wsh-ssh-facts' }, facts.map(([label, value]) => h(React.Fragment, { key: label },
        h('dt', null, label), h('dd', null, value)))),
      h('section', { className: 'wsh-ssh-section' },
        h('h3', null, t('ports')), h('p', { className: 'wsh-ssh-muted' }, t('portsHint')),
        ports.length
          ? h('ul', { className: 'wsh-ssh-ports' }, ports.map((forward) => h('li', { key: forward.id },
            h('code', null, `${forward.localHost}:${forward.localPort ?? '—'} → ${forward.remoteHost}:${forward.remotePort ?? '—'}`),
            h('span', { className: 'wsh-ssh-port-state' }, portStateText(t, forward.state)),
            h(Button, {
              disabled: Boolean(busy), 'aria-label': `${t('removeForward')}: ${forward.remoteHost}:${forward.remotePort ?? '—'}`,
              onClick: () => { void onPortAction(connection, 'remove', forward.id); },
            }, t('removeForward')))))
          : h('p', { className: 'wsh-ssh-muted' }, t('noPorts')),
        h(Notice, { notice: lastError ?? notices, t }),
        h('form', { className: 'wsh-ssh-port-form', autoComplete: 'off', onSubmit: submit },
          h(Field, { label: t('remoteHost'), error: errors.remoteHost ? t(errors.remoteHost) : null },
            h('input', { className: 'wsh-ssh-input', value: draft.remoteHost, disabled: Boolean(busy), onChange: (event) => setDraft((current) => ({ ...current, remoteHost: event.target.value })) })),
          h(Field, { label: t('remotePort'), error: errors.remotePort ? t(errors.remotePort) : null },
            h('input', { className: 'wsh-ssh-input', value: draft.remotePort, inputMode: 'numeric', disabled: Boolean(busy), onChange: (event) => setDraft((current) => ({ ...current, remotePort: event.target.value })) })),
          h(Field, { label: t('localPort'), error: errors.localPort ? t(errors.localPort) : null },
            h('input', { className: 'wsh-ssh-input', value: draft.localPort, inputMode: 'numeric', disabled: Boolean(busy), onChange: (event) => setDraft((current) => ({ ...current, localPort: event.target.value })) })),
          h('div', { className: 'wsh-ssh-actions' }, h(Button, { type: 'submit', disabled: Boolean(busy) }, t('addForward'))))),
      h('footer', { className: 'wsh-ssh-dialog-footer' }, h(Button, { onClick: () => onClose?.('close'), disabled: Boolean(busy), 'data-autofocus': true }, t('close'))));
  }

  // ---------------------------------------------------------------------------
  // Add connection: alias only; search, pick from OpenSSH, or type it.

  function AddDialog({ catalog, busy, operation, error, onSave, onSearch, onCancel, t }) {
    const [query, setQuery] = useState('');
    const [alias, setAlias] = useState('');
    const [fieldError, setFieldError] = useState('');
    const hosts = filterSshHosts(catalog.hosts, query);
    const saving = operation === 'save';
    const submit = (event) => {
      event.preventDefault();
      if (busy) return;
      const value = firstString(alias);
      if (!value) { setFieldError(t('aliasRequired')); return; }
      setFieldError('');
      void onSave({ hostAlias: value, name: value });
    };
    return h(Dialog, { title: t('addTitle'), onClose: onCancel, busy, t },
      h('p', { className: 'wsh-ssh-muted' }, t('addHint')),
      h(Notice, { notice: error, t }),
      h('div', { className: 'wsh-ssh-search' },
        h(Field, { label: t('search') },
          h('input', {
            className: 'wsh-ssh-input', type: 'search', value: query, placeholder: t('searchHint'), 'data-autofocus': true, disabled: saving,
            onChange: (event) => setQuery(event.target.value),
            onKeyDown: (event) => { if (event.key === 'Enter') { event.preventDefault(); if (!catalog.loading) onSearch(query); } },
          })),
        h(Button, { onClick: () => onSearch(query), disabled: catalog.loading || saving }, t(catalog.loading ? 'searching' : 'searchAction'))),
      catalog.error ? h(Notice, { notice: catalog.error, t }) : null,
      catalog.stale ? h('p', { className: 'wsh-ssh-status', role: 'status' }, t('catalogStale')) : null,
      catalog.loading ? h('p', { className: 'wsh-ssh-status', role: 'status' }, t('catalogLoading')) : null,
      hosts.length
        ? h('ul', { className: 'wsh-ssh-picker', 'aria-label': t('search') }, hosts.map((host) => h('li', { key: host.alias },
          h('button', {
            type: 'button', className: 'wsh-ssh-picker-row', 'aria-pressed': alias === host.alias, disabled: saving,
            onClick: () => { setAlias(host.alias); setFieldError(''); },
          },
          h('strong', null, host.alias),
          h('code', null, `${host.user ? host.user + '@' : ''}${host.hostName || '—'}${host.port ? ':' + host.port : ''}`)))))
        : !catalog.loading ? h('p', { className: 'wsh-ssh-status', role: 'status' }, t('noMatches')) : null,
      h('form', { className: 'wsh-ssh-add-form', autoComplete: 'off', onSubmit: submit },
        h(Field, { label: t('manualAlias'), error: fieldError || undefined },
          h('input', { className: 'wsh-ssh-input', value: alias, required: true, spellCheck: false, disabled: saving, onChange: (event) => { setAlias(event.target.value); setFieldError(''); } })),
        h('footer', { className: 'wsh-ssh-dialog-footer' },
          h(Button, { onClick: onCancel, disabled: saving }, t('cancel')),
          h(Button, { kind: 'primary', type: 'submit', disabled: saving }, t(saving ? 'saving' : 'save')))));
  }

  // ---------------------------------------------------------------------------
  // Main component

  function SshLauncher(props = {}) {
    const {
      active = true, locale = 'en', initialHostId = '', viewCounts = {},
      refreshPollMs = 5000, connectPollMs = 1500,
      tracks = null,
      upgradePollMs = 1200,
    } = props;
    const pollInterval = Number.isSafeInteger(upgradePollMs) && upgradePollMs >= 0 ? upgradePollMs : 1200;
    const refreshPoll = Number.isSafeInteger(refreshPollMs) && refreshPollMs > 0 ? refreshPollMs : 5000;
    const connectPoll = Number.isSafeInteger(connectPollMs) && connectPollMs > 0 ? connectPollMs : 1500;
    const onOpenWeb = typeof props.onOpenWeb === 'function' ? props.onOpenWeb : depsCallbacks.onOpenWeb;
    const onStopWeb = typeof props.onStopWeb === 'function' ? props.onStopWeb : depsCallbacks.onStopWeb;
    const notify = typeof props.notify === 'function' ? props.notify : depsCallbacks.notify;
    const t = useMemo(() => {
      const dictionary = messages[locale === 'zh' ? 'zh' : 'en'];
      return (key, ...args) => {
        const value = dictionary[key] ?? messages.en[key] ?? key;
        return typeof value === 'function' ? value(...args) : value;
      };
    }, [locale]);

    const [status, setStatus] = useState({ loading: true, stale: false, error: null, value: { connections: [], dshVersion: '' } });
    const [selectedId, setSelectedId] = useState('');
    const [details, setDetails] = useState({});
    const [catalog, setCatalog] = useState({ hosts: [], loading: false, error: null, stale: false });
    const [dialog, setDialog] = useState(null);
    const [menu, setMenu] = useState(null);
    // One scope string per in-flight action (`sync:<connectionId>`). A long
    // sync on one connection must not freeze the rows of every other one.
    const [busy, setBusy] = useState(() => new Set());
    const [operation, setOperation] = useState('');
    const [openProgress, setOpenProgress] = useState({});
    const [notices, setNotices] = useState({});
    const [portNotice, setPortNotice] = useState(null);

    const alive = useRef(false);
    const statusToken = useRef({ generation: 0, abort: null });
    const detailTokens = useRef(new Map());
    const catalogToken = useRef({ generation: 0, abort: null });
    const connectTokens = useRef(new Map());
    const upgradeTokens = useRef(new Map());
    const saveToken = useRef({ generation: 0, abort: null });
    const initialApplied = useRef(false);

    const api = async (path, input, signal, options) => {
      const value = await apiRaw(path, input, signal, options);
      if (value && typeof value === 'object' && value.ok === false) {
        const reason = typeof value.error?.message === 'string' && value.error.message.trim()
          ? value.error.message.trim().slice(0, 200) : 'The request failed.';
        throw Object.assign(new Error(reason), { code: safeError(value.error ?? value).code });
      }
      return value;
    };
    const abortable = () => (typeof globalThis.AbortController === 'function' ? new globalThis.AbortController() : null);
    // Keep a short, bounded copy of the cause so an unmapped failure still
    // says what went wrong; React renders it as text, never as markup.
    const failure = (cause) => {
      const message = typeof cause?.message === 'string' ? cause.message.trim().slice(0, 160) : '';
      return { kind: 'error', code: safeError(cause).code, ...message ? { detail: message } : {} };
    };
    const putNotice = (scope, notice) => setNotices((current) => ({ ...current, [scope]: notice }));
    const dropNotice = (scope) => setNotices((current) => {
      if (!Object.hasOwn(current, scope)) return current;
      const next = { ...current };
      delete next[scope];
      return next;
    });
    const cancelReads = () => {
      statusToken.current.abort?.abort();
      statusToken.current.abort = null;
      statusToken.current.generation += 1;
      for (const token of detailTokens.current.values()) token.abort?.abort();
      detailTokens.current.clear();
      catalogToken.current.abort?.abort();
      catalogToken.current.abort = null;
      catalogToken.current.generation += 1;
      for (const token of upgradeTokens.current.values()) clearTimeout(token.timer);
      upgradeTokens.current.clear();
    };
    const cancelInflight = () => {
      cancelReads();
      for (const token of connectTokens.current.values()) token.abort?.abort();
      connectTokens.current.clear();
      saveToken.current.abort?.abort();
      saveToken.current.abort = null;
      saveToken.current.generation += 1;
    };
    const beginBusy = (scope) => setBusy((current) => new Set([...current, scope]));
    const busyAny = () => busy.size > 0;
    const rowBusy = (connectionId) => typeof connectionId === 'string' && connectionId.length > 0
      && [...busy].some((scope) => scope.endsWith(`:${connectionId}`));
    const clearBusy = (scope) => {
      setBusy((current) => {
        if (!current.has(scope)) return current;
        const next = new Set(current);
        next.delete(scope);
        return next;
      });
      setOperation((current) => (current.startsWith('open:') || current.startsWith('open-card:') || current.startsWith('stop:')
        || current === scope || current === 'connect' || current === 'restart' ? '' : current));
    };
    const putOpenProgress = (hostId, value) => {
      const progress = normalizeOpenProgress(value);
      if (!progress) return;
      setOpenProgress((current) => ({ ...current, [hostId]: progress }));
    };
    const clearOpenProgress = (hostId) => setOpenProgress((current) => {
      if (!Object.hasOwn(current, hostId)) return current;
      const next = { ...current };
      delete next[hostId];
      return next;
    });
    const track = (label, event, hostId = '') => {
      if (Array.isArray(tracks)) tracks.push({ label, event, hostId });
    };
    const notifySafely = (key) => {
      if (typeof notify !== 'function') return;
      try {
        const result = notify({ level: key.startsWith('error') || key === 'busy' ? 'error' : 'info', message: t(key) });
        if (result && typeof result.then === 'function') result.catch(() => {});
      } catch { /* User feedback must never break the launcher. */ }
    };

    async function loadStatus({ manual = false } = {}) {
      if (!alive.current) return false;
      const generation = ++statusToken.current.generation;
      statusToken.current.abort?.abort();
      const controller = abortable();
      statusToken.current.abort = controller;
      if (manual) setStatus((current) => ({ ...current, loading: true }));
      try {
        const value = normalizeStatus(await api('/status', {}, controller?.signal));
        if (!alive.current || generation !== statusToken.current.generation) return false;
        setStatus((current) => ({
          loading: false, stale: false, error: null,
          value: { connections: value.connections, dshVersion: value.dshVersion || current.value.dshVersion },
        }));
        setSelectedId((current) => {
          if (current && value.connections.some((connection) => connection.id === current)) return current;
          if (!initialApplied.current && initialHostId && value.connections.some((connection) => connection.id === initialHostId)) {
            initialApplied.current = true;
            return initialHostId;
          }
          initialApplied.current = true;
          return value.connections[0]?.id ?? '';
        });
        return true;
      } catch (cause) {
        if (!alive.current || generation !== statusToken.current.generation) return false;
        setStatus((current) => ({
          loading: false, stale: current.value.connections.length > 0, error: failure(cause), value: current.value,
        }));
        return false;
      }
    }

    async function loadDetail(hostId) {
      if (!alive.current || !hostId) return null;
      const previous = detailTokens.current.get(hostId);
      previous?.abort?.abort();
      const generation = (previous?.generation ?? 0) + 1;
      const controller = abortable();
      const token = { generation, abort: controller };
      detailTokens.current.set(hostId, token);
      setDetails((current) => ({ ...current, [hostId]: { ...(current[hostId] ?? emptyDetail(hostId)), refreshing: true } }));
      try {
        const [value, discovered] = await Promise.all([
          api('/web/list', { hostId }, controller?.signal).then(normalizeWebList),
          // A host without cards support answers an empty list; discovery must
          // never fail the Web Host list itself.
          api('/web/discovered', { hostId }, controller?.signal).then(normalizeDiscovered, () => []),
        ]);
        if (!alive.current || detailTokens.current.get(hostId) !== token) return null;
        setDetails((current) => {
          const before = current[hostId] ?? emptyDetail(hostId);
          // Idle disconnects are expected now. Keep the rows we last saw so the
          // restart/sync/stop buttons do not blink away; acting on them reconnects.
          const keepRows = value.connected === false && value.hosts.length === 0;
          return {
            ...current,
            [hostId]: {
              hostId, refreshing: false, stale: keepRows, error: null,
              profiles: value.profiles, hosts: keepRows ? before.hosts : value.hosts, discovered: keepRows ? before.discovered : discovered, profilesSource: value.profilesSource,
              connected: value.connected,
              phase: value.connected ? 'connected' : CONNECTED_PHASES.has(before.phase) ? 'idle' : before.phase,
            },
          };
        });
        return value;
      } catch (cause) {
        if (!alive.current || detailTokens.current.get(hostId) !== token) return null;
        setDetails((current) => ({
          ...current,
          [hostId]: {
            ...(current[hostId] ?? emptyDetail(hostId)), refreshing: false,
            stale: (current[hostId]?.hosts?.length ?? 0) > 0 || (current[hostId]?.profiles?.length ?? 0) > 0,
            error: failure(cause),
          },
        }));
        return null;
      }
    }

    async function loadCatalog(query = '') {
      if (!alive.current) return false;
      const generation = ++catalogToken.current.generation;
      catalogToken.current.abort?.abort();
      const controller = abortable();
      catalogToken.current.abort = controller;
      const needle = firstString(query);
      setCatalog((current) => ({ ...current, loading: true }));
      try {
        const hosts = normalizeSshHosts(await api('/ssh-hosts', needle ? { query: needle } : {}, controller?.signal));
        if (!alive.current || generation !== catalogToken.current.generation) return false;
        setCatalog((current) => ({ hosts, loading: false, error: null, stale: Boolean(current.error) || current.stale }));
        return true;
      } catch (cause) {
        if (!alive.current || generation !== catalogToken.current.generation) return false;
        setCatalog((current) => ({ ...current, loading: false, stale: current.hosts.length > 0, error: failure(cause) }));
        return false;
      }
    }

    const selected = status.value.connections.find((connection) => connection.id === selectedId) ?? null;
    const statusRef = useRef(status);
    const selectedRef = useRef(selectedId);
    statusRef.current = status;
    selectedRef.current = selectedId;
    const detail = details[selectedId] ?? emptyDetail(selectedId);

    useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
    // Source switch: only the active source loads, and in-flight work is cancelled.
    useEffect(() => {
      if (!active) { cancelReads(); return; }
      void loadStatus();
    }, [active]);
    useEffect(() => {
      if (!active || !selectedId) return;
      void loadDetail(selectedId);
    }, [active, selectedId]);
    // The panel keeps itself current while it is on screen: a connection that is
    // still coming up is polled quickly, and a settled one is re-read at a slow
    // cadence. Nothing is polled while the page is hidden or another source is
    // selected, so a backgrounded tab costs no SSH exec.
    useEffect(() => {
      if (!active) return undefined;
      let timer = null;
      let cancelled = false;
      // The injected document is the only one that exists in a bare renderer
      // host; reading a global here would throw outside a browser.
      const hidden = () => injectedDocument?.visibilityState === 'hidden';
      const run = async () => {
        if (cancelled || !alive.current) return;
        if (!hidden()) {
          try {
            await loadStatus();
            const id = selectedRef.current;
            if (id) await loadDetail(id);
          } catch { /* both readers report their own failures */ }
        }
        if (cancelled || !alive.current) return;
        const connecting = statusRef.current.value.connections
          .some((connection) => connection.connected !== true);
        timer = setTimeout(run, connecting ? connectPoll : refreshPoll);
      };
      timer = setTimeout(run, refreshPoll);
      const onVisible = () => {
        if (cancelled || hidden()) return;
        clearTimeout(timer);
        void run();
      };
      injectedDocument?.addEventListener?.('visibilitychange', onVisible);
      return () => {
        cancelled = true;
        clearTimeout(timer);
        injectedDocument?.removeEventListener?.('visibilitychange', onVisible);
      };
    }, [active, connectPoll, refreshPoll]);

    // A connection that just became ready is read once right away, so the rows
    // appear even when a poll happened to land while the SSH session was still
    // being established.
    const readySeen = useRef(new Set());
    useEffect(() => {
      const nowReady = status.value.connections.filter((connection) => connection.connected === true)
        .map((connection) => connection.id);
      const became = nowReady.filter((id) => !readySeen.current.has(id));
      readySeen.current = new Set(nowReady);
      if (!became.length) return;
      const id = selectedRef.current;
      if (id && became.includes(id)) void loadDetail(id);
    }, [status]);
    useEffect(() => () => {
      alive.current = false;
      cancelInflight();
    }, []);

    // Selection only expands a connection; it never connects or starts a Host.
    function select(connection) {
      if (!alive.current || !connection) return;
      setSelectedId(connection.id);
      setMenu(null);
    }

    function applyUpgrade(connectionId, profileId, upgrade) {
      setDetails((current) => {
        const detail = current[connectionId] ?? emptyDetail(connectionId);
        return {
          ...current,
          [connectionId]: {
            ...detail,
            hosts: detail.hosts.map((host) => host.profileId === profileId ? { ...host, upgrade } : host),
          },
        };
      });
    }

    /**
     * Polls the host list while an upgrade runs. The server exposes only the
     * fixed phase/step fields; the client maps them to localized copy.
     */
    function pollUpgrade(connectionId, profileId) {
      const key = `${connectionId}:${profileId}`;
      const previous = upgradeTokens.current.get(key);
      if (previous) clearTimeout(previous.timer);
      const token = { timer: null };
      upgradeTokens.current.set(key, token);
      const tick = async () => {
        if (!alive.current || upgradeTokens.current.get(key) !== token) return;
        const value = await loadDetail(connectionId);
        if (!alive.current || upgradeTokens.current.get(key) !== token) return;
        const host = value?.hosts?.find((item) => item.profileId === profileId);
        const phase = host?.upgrade?.phase;
        if (phase === 'running') {
          token.timer = setTimeout(tick, pollInterval);
          return;
        }
        upgradeTokens.current.delete(key);
        if (phase === 'failed') {
          putNotice(`host:${connectionId}`, { kind: 'error', code: host.upgrade.error?.code ?? 'UPGRADE_PLUGIN_FAILED' });
          track('upgrade', 'failed', connectionId);
        } else if (phase === 'done') {
          putNotice(`host:${connectionId}`, { kind: 'notice', code: 'UPGRADE_DONE' });
          track('upgrade', 'complete', connectionId);
          // One more read clears the finished state and shows the new version.
          void loadDetail(connectionId);
        } else {
          // The server cleared the finished state between polls: read the new
          // version once more so the row reflects it.
          void loadDetail(connectionId);
        }
      };
      token.timer = setTimeout(tick, pollInterval);
    }

    // The switch is the desired state, not only a startup preference: turning it
    // on connects now through the interactive path (so an auth prompt can
    // appear) and records the policy only once the connection exists. A failed
    // attempt puts the switch back, so "on" always means "connected".
    async function toggleAutoConnect(connection, enabled) {
      if (!alive.current || !connection || rowBusy(connection.id)) return false;
      const on = enabled === true;
      const setSwitch = (value) => setStatus((current) => ({
        ...current,
        value: {
          ...current.value,
          connections: current.value.connections.map((item) => item.id === connection.id ? { ...item, autoConnect: value } : item),
        },
      }));
      if (on) {
        setSwitch(true);
        if (connection.connected === true) return persistAutoConnect(connection, true, setSwitch);
        const connected = await requestConnect(connection);
        if (!alive.current) return false;
        if (!connected) { setSwitch(false); return false; }
        return persistAutoConnect(connection, true, setSwitch);
      }
      return persistAutoConnect(connection, false, setSwitch);
    }

    /**
     * Writes the switch to the stored record. Turning it off also disconnects:
     * the remote Hosts keep running, this machine just stops managing them.
     */
    async function persistAutoConnect(connection, on, setSwitch) {
      beginBusy(`toggle:${connection.id}`);
      setOperation(`toggle:${connection.id}`);
      // The connect result is already on screen; only the off path replaces it.
      if (!on) dropNotice(`host:${connection.id}`);
      const controller = abortable();
      try {
        payload(await api('/hosts', {
          action: 'upsert', hostId: connection.id,
          host: { id: connection.id, hostAlias: connection.hostAlias, name: connection.name, autoConnect: on },
        }, controller?.signal));
        if (!alive.current) return false;
        if (!on) {
          payload(await api('/disconnect', { hostId: connection.id }, controller?.signal));
          if (!alive.current) return false;
          setStatus((current) => ({
            ...current,
            value: {
              ...current.value,
              connections: current.value.connections.map((item) => item.id === connection.id
                ? { ...item, autoConnect: false, phase: 'idle', instanceId: '' } : item),
            },
          }));
          setDetails((current) => ({
            ...current,
            [connection.id]: { ...(current[connection.id] ?? emptyDetail(connection.id)), connected: false, phase: 'idle', error: null },
          }));
          putNotice(`host:${connection.id}`, { kind: 'notice', code: 'AUTO_CONNECT_OFF' });
          void loadDetail(connection.id);
        }
        track('autoConnect', on ? 'enabled' : 'disabled', connection.id);
        notifySafely(on ? 'autoConnectSaved' : 'autoConnectOffSaved');
        return true;
      } catch (cause) {
        if (alive.current) {
          // Keep the switch where the connection actually is.
          setSwitch(connection.connected === true);
          putNotice(`host:${connection.id}`, failure(cause));
        }
        return false;
      } finally {
        if (alive.current) clearBusy(`toggle:${connection.id}`);
      }
    }

    async function connectOnce(connection, controller) {
      const result = payload(await api('/connect', {
        hostId: connection.id, background: false,
      }, controller?.signal));
      return normalizeConnection(object(result).host);
    }

    async function requestConnect(connection, { regenerate = false } = {}) {
      if (!alive.current || !connection || rowBusy(connection.id)) return false;
      if (connectTokens.current.has(connection.id)) return false;
      const controller = abortable();
      const token = { aborted: false, abort: () => controller?.abort() };
      connectTokens.current.set(connection.id, token);
      beginBusy(`connect:${connection.id}`);
      setOperation(regenerate ? 'restart' : 'connect');
      dropNotice(`host:${connection.id}`);
      try {
        if (regenerate) {
          payload(await api('/disconnect', { hostId: connection.id }, controller?.signal));
          if (!alive.current || connectTokens.current.get(connection.id) !== token) return false;
        }
        const host = await connectOnce(connection, controller);
        if (!alive.current || token.aborted || connectTokens.current.get(connection.id) !== token) return false;
        setStatus((current) => ({
          ...current,
          value: {
            ...current.value,
            connections: current.value.connections.map((item) => item.id === connection.id
              ? {
                ...item, phase: host?.phase || 'connected', remoteVersion: host?.remoteVersion || item.remoteVersion,
                instanceId: host?.instanceId || item.instanceId, error: null,
              } : item),
          },
        }));
        setDetails((current) => ({
          ...current,
          [connection.id]: { ...(current[connection.id] ?? emptyDetail(connection.id)), connected: true, phase: 'connected', error: null },
        }));
        const aligned = host?.pluginAlignment;
        putNotice(`host:${connection.id}`, aligned?.ok && aligned.items?.length
          ? { kind: 'notice', code: 'PLUGINS_ALIGNED', count: aligned.items.length }
          : { kind: 'notice', code: regenerate ? 'RESTARTED' : 'CONNECTED' });
        track(regenerate ? 'restart' : 'connect', 'complete', connection.id);
        notifySafely(regenerate ? 'restarted' : 'connectNotice');
        void loadDetail(connection.id);
        return true;
      } catch (cause) {
        if (!alive.current || connectTokens.current.get(connection.id) !== token) return false;
        if (controller?.signal?.aborted) {
          putNotice(`host:${connection.id}`, { kind: 'notice', code: 'OPERATION_CANCELLED' });
          return false;
        }
        putNotice(`host:${connection.id}`, failure(cause));
        track(regenerate ? 'restart' : 'connect', 'failed', connection.id);
        return false;
      } finally {
        if (connectTokens.current.get(connection.id) === token) connectTokens.current.delete(connection.id);
        if (alive.current) clearBusy(`connect:${connection.id}`);
      }
    }

    function cancelConnect(connection) {
      const token = connection ? connectTokens.current.get(connection.id) : null;
      if (!token) return;
      token.aborted = true;
      token.abort?.();
      track('connect', 'cancel', connection.id);
    }

    async function disconnect(connection) {
      if (!alive.current || !connection) return false;
      beginBusy(`disconnect:${connection.id}`);
      setOperation(`disconnect:${connection.id}`);
      try {
        payload(await api('/disconnect', { hostId: connection.id }));
        if (!alive.current) return false;
        setStatus((current) => ({
          ...current,
          value: { ...current.value, connections: current.value.connections.map((item) => item.id === connection.id ? { ...item, phase: 'idle', instanceId: '' } : item) },
        }));
        setDetails((current) => ({
          ...current,
          [connection.id]: { ...(current[connection.id] ?? emptyDetail(connection.id)), connected: false, phase: 'idle', error: null },
        }));
        putNotice(`host:${connection.id}`, { kind: 'notice', code: 'DISCONNECTED' });
        track('disconnect', 'complete', connection.id);
        notifySafely('disconnectedNotice');
        void loadDetail(connection.id);
        return true;
      } catch (cause) {
        if (alive.current) putNotice(`host:${connection.id}`, failure(cause));
        return false;
      } finally {
        if (alive.current) clearBusy(`disconnect:${connection.id}`);
      }
    }

    // Web Hosts: the URL is handed to onOpenWeb and never stored in state.
    function handoffWeb(connection, profile, value, mode) {
      const raw = payload(value);
      const instanceId = firstString(raw.instanceId);
      const returnedProfileId = firstString(raw.profileId);
      const profileId = firstString(returnedProfileId, profile?.id);
      const url = loopbackUrl(raw.url);
      if (!instanceId || (profile?.id && returnedProfileId && returnedProfileId !== profile.id) || typeof onOpenWeb !== 'function') {
        putNotice(`host:${connection.id}`, { kind: 'error', code: 'INVALID_RESPONSE' });
        return false;
      }
      if (!url) {
        putNotice(`host:${connection.id}`, { kind: 'error', code: 'INVALID_WEB_URL' });
        return false;
      }
      const target = { id: connection.id, name: connection.name, hostAlias: connection.hostAlias, connected: connection.phase === 'connected' };
      try {
        onOpenWeb(target, url, { instanceId, profileId });
      } catch {
        putNotice(`host:${connection.id}`, { kind: 'error', code: 'INVALID_WEB_URL' });
        return false;
      }
      track(mode, 'complete', connection.id);
      notifySafely('webOpened');
      void loadDetail(connection.id);
      return true;
    }

    async function cleanupRuntime(connection) {
      if (!alive.current || rowBusy(connection.id) || !connection) return false;
      beginBusy(`cleanup:${connection.id}`);
      dropNotice(`host:${connection.id}`);
      try {
        const result = await api('/cleanup-runtime', { hostId: connection.id });
        if (!alive.current) return false;
        const freed = Number(result?.freedBytes) || 0;
        notifySafely(freed > 0 ? t('cleanupRuntimeDone', `${(freed / (1024 * 1024)).toFixed(1)} MB`) : t('cleanupRuntimeNone'));
        await loadDetail(connection.id);
        return true;
      } catch (cause) {
        if (alive.current) putNotice(`host:${connection.id}`, failure(cause));
        return false;
      } finally {
        if (alive.current) clearBusy(`cleanup:${connection.id}`);
      }
    }

    function openWeb(connection, profile) {
      if (!alive.current || rowBusy(connection.id) || !connection) return;
      beginBusy(`open:${connection.id}`);
      setOperation(`open:${profile.id}`);
      dropNotice(`host:${connection.id}`);
      putOpenProgress(connection.id, { phase: 'checking' });
      const report = (value) => { if (alive.current) putOpenProgress(connection.id, value); };
      api('/web/open', { hostId: connection.id, profileId: profile.id }, undefined, { onProgress: report }).then((value) => {
        if (alive.current) handoffWeb(connection, profile, value, 'open');
      }, (cause) => {
        if (alive.current) putNotice(`host:${connection.id}`, failure(cause));
      }).finally(() => {
        if (alive.current) {
          clearOpenProgress(connection.id);
          clearBusy(`open:${connection.id}`);
        }
      });
    }

    async function restartDiscovered(connection, card) {
      if (!alive.current || rowBusy(connection.id) || !connection || !card?.instanceId) return false;
      beginBusy(`restart:${connection.id}`);
      setOperation(`restart:${connection.id}`);
      dropNotice(`host:${connection.id}`);
      try {
        await api('/web/discovered/restart', { hostId: connection.id, instanceId: card.instanceId });
        if (!alive.current) return false;
        notifySafely('discoveredRestarted');
        await loadDetail(connection.id);
        return true;
      } catch (cause) {
        if (alive.current) putNotice(`host:${connection.id}`, failure(cause));
        return false;
      } finally {
        if (alive.current) clearBusy(`restart:${connection.id}`);
      }
    }

    async function syncDiscovered(connection, card) {
      if (!alive.current || rowBusy(connection.id) || !connection || !card?.instanceId) return false;
      beginBusy(`sync:${connection.id}`);
      setOperation(`sync:${connection.id}`);
      dropNotice(`host:${connection.id}`);
      try {
        const result = await api('/web/discovered/sync', { hostId: connection.id, instanceId: card.instanceId });
        if (!alive.current) return false;
        const items = Array.isArray(result.items) ? result.items : [];
        const failed = items.filter((item) => item.ok !== true).length;
        const installed = items.filter((item) => item.ok === true).length;
        const aligned = Array.isArray(result.config?.appended) ? result.config.appended.length : 0;
        const configError = result.config?.error ? String(result.config.error) : '';
        const restartFailed = result.restartFailed === true;
        // Entries the Host refused are reported instead of being hidden behind
        // "already aligned": the profile really is missing them, and it cannot
        // hold them until something provides their rows.
        const skippedConfig = (Array.isArray(result.config?.dropped) ? result.config.dropped.length : 0)
          + (Array.isArray(result.config?.ignored) ? result.config.ignored.length : 0);
        if (failed) notifySafely(t('discoveredSyncFailed', failed));
        else if (restartFailed) notifySafely('discoveredSyncRestartFailed');
        else if (configError) notifySafely(configError);
        else {
          const parts = [];
          if (installed || aligned) parts.push(t('discoveredSynced', installed, aligned));
          if (skippedConfig) parts.push(t('discoveredSyncSkipped', skippedConfig));
          if (skippedConfig) putNotice(`host:${connection.id}`, { kind: 'notice', code: 'SYNC_SKIPPED', count: skippedConfig });
          notifySafely(parts.length ? parts.join(' ') : t('discoveredSyncedNone'));
        }
        await loadDetail(connection.id);
        return true;
      } catch (cause) {
        if (alive.current) putNotice(`host:${connection.id}`, failure(cause));
        return false;
      } finally {
        if (alive.current) {
          clearBusy(`sync:${connection.id}`);
          // The confirm dialog opens before the request; a second click on the
          // row (or a replayed event) must not leave it on screen afterwards.
          setDialog((current) => (current?.type === 'sync-discovered' ? null : current));
        }
      }
    }

    async function stopDiscovered(connection, card) {
      if (!alive.current || rowBusy(connection.id) || !connection || !card?.instanceId) return false;
      beginBusy(`stop:${connection.id}`);
      dropNotice(`host:${connection.id}`);
      try {
        await api('/web/discovered/stop', { hostId: connection.id, instanceId: card.instanceId });
        if (!alive.current) return false;
        notifySafely('discoveredStopped');
        await loadDetail(connection.id);
        return true;
      } catch (cause) {
        if (alive.current) putNotice(`host:${connection.id}`, failure(cause));
        return false;
      } finally {
        if (alive.current) clearBusy(`stop:${connection.id}`);
      }
    }

    function openDiscovered(connection, card) {
      if (!alive.current || rowBusy(connection.id) || !connection || !card?.instanceId) return;
      beginBusy(`open:${connection.id}`);
      setOperation(`open-card:${card.instanceId}`);
      dropNotice(`host:${connection.id}`);
      putOpenProgress(connection.id, { phase: 'checking' });
      const report = (value) => { if (alive.current) putOpenProgress(connection.id, value); };
      api('/web/discovered/attach', { hostId: connection.id, instanceId: card.instanceId }, undefined, { onProgress: report }).then((value) => {
        if (!alive.current) return;
        handoffWeb(connection, { id: firstString(value?.profileId, card.profileId) }, value, 'open');
      }, (cause) => {
        if (alive.current) putNotice(`host:${connection.id}`, failure(cause));
      }).finally(() => {
        if (alive.current) {
          clearOpenProgress(connection.id);
          clearBusy(`open:${connection.id}`);
        }
      });
    }

    function stopWeb(connection, host) {
      if (!alive.current || rowBusy(connection.id) || !host?.instanceId || !connection) return;
      beginBusy(`stop:${connection.id}`);
      setOperation(`stop:${host.profileId}`);
      dropNotice(`host:${connection.id}`);
      api('/web/stop', { hostId: connection.id, instanceId: host.instanceId }).then(() => {
        if (!alive.current) return;
        putNotice(`host:${connection.id}`, { kind: 'notice', code: 'WEB_STOPPED' });
        try { onStopWeb?.(publicHost(connection), host.instanceId); } catch { /* callback errors are not UI state */ }
        notifySafely('stoppedNotice');
        track('stop', 'complete', connection.id);
        void loadDetail(connection.id);
      }, (cause) => {
        if (alive.current) putNotice(`host:${connection.id}`, failure(cause));
      }).finally(() => {
        if (alive.current) clearBusy(`stop:${connection.id}`);
      });
    }

    // Port forwards add/remove; a failed add keeps the user's draft.
    async function portAction(connection, action, input) {
      if (!alive.current || !connection) return { ok: false };
      beginBusy(`port:${action}:${connection.id}`);
      try {
        const raw = object(await api('/ports', action === 'add'
          ? { hostId: connection.id, action: 'add', forward: object(input) }
          : { hostId: connection.id, action: 'remove', id: input }));
        if (!alive.current) return { ok: false };
        const forwards = normalizePorts(Array.isArray(raw.forwards) ? raw.forwards : []);
        setStatus((current) => ({
          ...current,
          value: { ...current.value, connections: current.value.connections.map((item) => item.id === connection.id ? { ...item, portForwards: forwards } : item) },
        }));
        setPortNotice({ kind: 'notice', code: action === 'add' ? 'PORT_ADDED' : 'PORT_REMOVED' });
        notifySafely(action === 'add' ? 'portAdded' : 'portRemoved');
        return { ok: true };
      } catch (cause) {
        if (alive.current) setPortNotice(failure(cause));
        return { ok: false, error: failure(cause) };
      } finally {
        if (alive.current) clearBusy(`port:${action}:${connection.id}`);
      }
    }

    function openAdd() {
      setDialog({ type: 'add' });
      setCatalog((current) => ({ ...current, error: null }));
      void loadCatalog('');
    }

    async function saveConnection(host) {
      if (!alive.current) return false;
      if (busyAny()) return false;
      beginBusy('save');
      setOperation('save');
      dropNotice('add');
      try {
        const value = normalizeConnection(object(payload(await api('/hosts', {
          action: 'upsert', host: { hostAlias: host.hostAlias, name: host.name || host.hostAlias },
        }))).host);
        if (!alive.current) return false;
        setDialog(null);
        notifySafely('hostSaved');
        track('save', 'complete');
        if (value) setSelectedId(value.id);
        await loadStatus();
        if (value) void loadDetail(value.id);
        return true;
      } catch (cause) {
        if (alive.current) putNotice('add', failure(cause));
        return false;
      } finally {
        if (alive.current) clearBusy('save');
      }
    }

    async function deleteConnection(connection) {
      if (!alive.current || !connection) return false;
      beginBusy(`delete:${connection.id}`);
      setOperation(`delete:${connection.id}`);
      dropNotice('confirm');
      try {
        await api('/hosts', { action: 'remove', hostId: connection.id });
        if (!alive.current) return false;
        setDialog(null);
        setDetails((current) => { const next = { ...current }; delete next[connection.id]; return next; });
        setStatus((current) => ({
          ...current,
          value: { ...current.value, connections: current.value.connections.filter((item) => item.id !== connection.id) },
        }));
        setSelectedId((current) => (current === connection.id ? '' : current));
        notifySafely('deleted');
        track('delete', 'complete', connection.id);
        await loadStatus();
        return true;
      } catch (cause) {
        if (alive.current) putNotice('confirm', failure(cause));
        return false;
      } finally {
        if (alive.current) clearBusy(`delete:${connection.id}`);
      }
    }

    function openMenu(connection, element) {
      if (!alive.current || !connection || rowBusy(connection.id)) return;
      setMenu({ hostId: connection.id, element: element ?? null });
    }
    function closeMenu(reason, action) {
      const currentMenu = menu;
      setMenu(null);
      if (!currentMenu || reason !== 'action') return;
      const connection = status.value.connections.find((item) => item.id === currentMenu.hostId);
      if (!connection) return;
      if (action === 'settings') { setPortNotice(null); setDialog({ type: 'settings', hostId: connection.id }); void loadDetail(connection.id); }
      else if (action === 'restart') void requestConnect(connection, { regenerate: true });
      else if (action === 'cleanup-runtime') { dropNotice('confirm'); setDialog({ type: 'cleanup-runtime', hostId: connection.id }); }
      else if (action === 'disconnect') void disconnect(connection);
      else if (action === 'delete') { dropNotice('confirm'); setDialog({ type: 'delete', hostId: connection.id }); }
    }
    const menuConnection = menu ? status.value.connections.find((item) => item.id === menu.hostId) ?? null : null;
    const menuConnected = Boolean(menuConnection && (CONNECTED_PHASES.has(menuConnection.phase) || details[menuConnection.id]?.connected));
    const menuBusy = menuConnection ? rowBusy(menuConnection.id) : busyAny();
    const menuItems = [
      { action: 'settings', label: t('menuSettings') },
      { action: 'restart', label: t('menuRestart'), disabled: menuBusy || !menuConnected },
      { action: 'cleanup-runtime', label: t('menuCleanupRuntime'), disabled: menuBusy || !menuConnected },
      { action: 'disconnect', label: t('menuDisconnect'), disabled: menuBusy || !menuConnected },
      { action: 'delete', label: t('menuDelete'), disabled: menuBusy, danger: true },
    ];

    const dialogConnection = dialog?.hostId ? status.value.connections.find((item) => item.id === dialog.hostId) ?? null : null;
    const dialogBusy = dialog?.hostId ? rowBusy(dialog.hostId) : busyAny();
    let modal = null;
    if (dialog?.type === 'add') {
      modal = h(AddDialog, {
        catalog, busy: dialogBusy, operation, error: notices.add ?? null,
        onSave: saveConnection, onSearch: (query) => { void loadCatalog(query); },
        onCancel: () => { if (!dialogBusy) setDialog(null); }, t,
      });
    } else if (dialog?.type === 'settings' && dialogConnection) {
      modal = h(SettingsDialog, {
        connection: dialogConnection, busy: dialogBusy, operation, ports: dialogConnection.portForwards,
        notices: portNotice, onClose: () => { if (!dialogBusy) { setDialog(null); setPortNotice(null); } },
        onPortAction: portAction, t,
      });
    } else if (dialog?.type === 'delete' && dialogConnection) {
      modal = h(Dialog, { title: t('deleteTitle'), onClose: () => { if (!dialogBusy) setDialog(null); }, busy: dialogBusy, t },
        h(ConfirmPanel, {
          message: t('deleteMessage'), confirmLabel: 'confirmDelete', busyLabel: 'deleting',
          busy: dialogBusy, danger: true, error: notices.confirm ?? null,
          onConfirm: () => { void deleteConnection(dialogConnection); },
          onCancel: () => { if (!dialogBusy) setDialog(null); }, t,
        }));
    } else if (dialog?.type === 'sync-discovered' && dialogConnection) {
      const card = dialog.card;
      modal = h(Dialog, { title: `${t('confirmSyncDiscovered')}: ${card?.profileId ?? ''}`, onClose: () => { if (!dialogBusy) setDialog(null); }, busy: dialogBusy, t },
        h(ConfirmPanel, {
          message: t('syncDiscoveredMessage'), confirmLabel: 'discoveredSync', busyLabel: 'busyOpening',
          busy: dialogBusy, danger: false,
          onConfirm: () => { const connection = dialogConnection; setDialog(null); void syncDiscovered(connection, card); },
          onCancel: () => { if (!dialogBusy) setDialog(null); }, t,
        }));
    } else if (dialog?.type === 'cleanup-runtime' && dialogConnection) {
      modal = h(Dialog, { title: `${t('confirmCleanupRuntime')}: ${dialogConnection.name}`, onClose: () => { if (!dialogBusy) setDialog(null); }, busy: dialogBusy, t },
        h(ConfirmPanel, {
          message: t('cleanupRuntimeMessage'), confirmLabel: 'menuCleanupRuntime', busyLabel: 'busyOpening',
          busy: dialogBusy, danger: true,
          onConfirm: () => { const connection = dialogConnection; setDialog(null); void cleanupRuntime(connection); },
          onCancel: () => { if (!dialogBusy) setDialog(null); }, t,
        }));
    } else if (dialog?.type === 'stop-discovered' && dialogConnection) {
      const card = dialog.card;
      modal = h(Dialog, { title: `${t('confirmStopDiscovered')}: ${card?.profileId ?? ''}`, onClose: () => { if (!dialogBusy) setDialog(null); }, busy: dialogBusy, t },
        h(ConfirmPanel, {
          message: t('stopDiscoveredMessage'), confirmLabel: 'discoveredStop', busyLabel: 'operation_stop',
          busy: dialogBusy, danger: true,
          onConfirm: () => { const connection = dialogConnection; setDialog(null); void stopDiscovered(connection, card); },
          onCancel: () => { if (!dialogBusy) setDialog(null); }, t,
        }));
    } else if (dialog?.type === 'stop' && dialogConnection) {
      const target = dialog.host;
      modal = h(Dialog, { title: `${t('confirmStop')}: ${target.profileId}`, onClose: () => { if (!dialogBusy) setDialog(null); }, busy: dialogBusy, t },
        h(ConfirmPanel, {
          message: t('stopMessage'), confirmLabel: 'confirmStop', busyLabel: 'operation_stop',
          busy: dialogBusy, danger: true,
          onConfirm: () => { const connection = dialogConnection; setDialog(null); stopWeb(connection, target); },
          onCancel: () => { if (!dialogBusy) setDialog(null); }, t,
        }));
    }

    const hostCounts = {};
    for (const connection of status.value.connections) {
      hostCounts[connection.id] = details[connection.id] ? details[connection.id].hosts.length
        : Number.isSafeInteger(connection.hostCount) ? connection.hostCount : null;
    }
    const viewMap = object(viewCounts);
    const detailLoaded = Object.hasOwn(details, selectedId);

    const selectedBusy = rowBusy(selectedId);
    return h('div', { className: 'wsh-ssh', 'data-active': active ? 'true' : 'false', 'aria-label': t('title') },
      h('div', { className: 'wsh-ssh-layout' },
        h(ConnectionList, {
          connections: status.value.connections, selectedId, loading: status.loading,
          error: status.error, stale: status.stale, rowBusy, busyAny, hostCounts,
          notices, onDismissNotice: (hostId) => dropNotice(`host:${hostId}`),
          menuOpen: menu?.hostId ?? '', menuItems,
          onCloseMenu: closeMenu, menuFocus: () => menu?.element ?? null,
          onSelect: select, onOpenMenu: openMenu,
          onToggleAutoConnect: (connection, enabled) => { void toggleAutoConnect(connection, enabled); },
          onAdd: openAdd, onRefresh: () => { void loadStatus({ manual: true }); },
          onDismiss: () => setStatus((current) => ({ ...current, error: null })), t,
        }),
        h(DetailPane, {
          connection: selected, detail, loading: detail.refreshing || !detailLoaded, busy: selectedBusy, operation, openProgress: openProgress[selectedId] ?? null, viewMap,
          notice: notices[`host:${selectedId}`] ?? null,
          onDismissNotice: () => dropNotice(`host:${selectedId}`),
          onCancel: () => cancelConnect(selected),
          onOpen: (profile) => { if (selected) openWeb(selected, profile); },
          onStop: (host) => { if (selected && host) setDialog({ type: 'stop', hostId: selected.id, host }); },
          onOpenDiscovered: (card) => { if (selected) openDiscovered(selected, card); },
          onRestartDiscovered: (card) => { if (selected) void restartDiscovered(selected, card); },
          onSyncDiscovered: (card) => { if (selected && !rowBusy(selected.id)) setDialog({ type: 'sync-discovered', hostId: selected.id, card }); },
          onStopDiscovered: (card) => { if (selected) setDialog({ type: 'stop-discovered', hostId: selected.id, card }); },
          onDismiss: () => dropNotice(`host:${selectedId}`), t,
        })),
      modal);
  }

  return Object.freeze({ SshLauncher, css, Dialog, Button, Field });
}

const css = buildCss();
