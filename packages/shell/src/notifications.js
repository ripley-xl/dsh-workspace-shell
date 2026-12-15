// Desktop notifications for embedded and Local Web sessions.
//
// Every DSH Web page runs this Client. It watches its own Session status and reports
// two events: a Turn settling, and a pending interaction that needs the user. An
// embedded page sends them to its framing Shell; the top-level Shell turns them into
// native notifications. The framing Shell owns the tab identity, so the guest never
// names a tab and never gains a navigation primitive of its own.
export const NOTIFICATION_EVENT = 'workspace-shell-notification';
export const OPEN_SESSION_EVENT = 'workspace-shell-open-session';
export const NOTIFICATION_VERSION = 1;
const NOTIFICATION_KINDS = new Set(['turn-end', 'approval', 'question', 'plan-review', 'attention']), PENDING_KINDS = new Set(['approval', 'question', 'plan-review']);
// Why the Turn ended. "other" covers aborted, interrupted, blocked and future kinds.
const NOTIFICATION_REASONS = new Set(['completed', 'error', 'max-tokens', 'aborted', 'interrupted', 'blocked', 'other']);
const NOTIFICATION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/, NOTIFICATION_REQUEST_ID = /^[A-Za-z0-9_-]{16,128}$/;
const NOTIFICATION_FIELD_LIMIT = 1024, NOTIFICATION_TEXT_LIMIT = 200, NOTIFICATION_TAG = 'workspace-shell:', NOTIFICATION_TURN_END_WAIT = 1200;
const attempt = (fn, fallback) => { try { return fn(); } catch { return fallback; } };
const notificationObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null, textOf = (value) => typeof value === 'string' ? value : '';

// Chromium drops control characters and collapses whitespace in notification copy;
// normalize here so both the body layout and the tests see the same string.
function notificationText(value, limit = NOTIFICATION_TEXT_LIMIT) {
  const normalized = textOf(value).replace(/[\u0000-\u001F\u007F-\u009F]/gu, ' ').replace(/\s+/gu, ' ').trim();
  return normalized.length > limit ? normalized.slice(0, limit - 1).trimEnd() + '…' : normalized;
}
// A malformed or oversized field rejects the whole frame: partial messages would
// otherwise present a half-truth about which Session needs attention.
const notificationField = (value) => value === undefined ? '' : typeof value === 'string' && value.length <= NOTIFICATION_FIELD_LIMIT ? notificationText(value) : null;

export function validNotificationEvent(data) {
  const value = notificationObject(data); if (!value || value.type !== NOTIFICATION_EVENT || value.version !== NOTIFICATION_VERSION) return null;
  const { event, kind, sessionId } = value;
  if (!['turn-end', 'attention'].includes(event) || !NOTIFICATION_KINDS.has(kind) || (event === 'turn-end') !== (kind === 'turn-end') || typeof sessionId !== 'string' || !NOTIFICATION_ID.test(sessionId)) return null;
  const fields = ['title', 'detail', 'error'].map((name) => notificationField(value[name])), reason = value.reason === undefined ? 'completed' : value.reason;
  // Whether the Host actually answered the Turn-end question. An older Guest has
  // no answer at all, which is not the same as "the Turn produced no reply".
  const textKnown = value.textKnown === undefined ? false : value.textKnown;
  if (fields.includes(null) || typeof reason !== 'string' || !NOTIFICATION_REASONS.has(reason) || typeof textKnown !== 'boolean' || typeof value.viewing !== 'boolean') return null;
  const [title, detail, error] = fields;
  return { event, kind, sessionId, title, detail, reason, error, textKnown, viewing: value.viewing };
}
export function validOpenSessionRequest(data) {
  const value = notificationObject(data); if (!value || value.type !== OPEN_SESSION_EVENT || value.version !== NOTIFICATION_VERSION) return null;
  if (typeof value.requestId !== 'string' || !NOTIFICATION_REQUEST_ID.test(value.requestId) || typeof value.sessionId !== 'string' || !NOTIFICATION_ID.test(value.sessionId)) return null;
  return { requestId: value.requestId, sessionId: value.sessionId }; }

// The detail line is the only line the body has, so a long reason must not push
// the notification past a readable size. The count suffix is appended afterwards
// and is never the part that gets cut.
const NOTIFICATION_DETAIL_LIMIT = 120;
const NOTIFICATION_COPY = {
  zh: { session: '会话', turnEnd: '回合结束', approval: '等待你确认', question: '等待你回答', planReview: '计划等待你确认', attention: '需要你处理', approvalTitle: '正在申请权限', questionTitle: '模型在等你回答', planTitle: '计划待确认', attentionTitle: '需要你处理',
    errorTitle: '生成失败', truncatedTitle: '输出被截断', error: '回合异常结束', truncated: '已达到输出 token 上限',
    questionNo: (index, count) => `第 ${index}/${count} 问`, options: (count) => `${count} 个选项`, wrap: (text) => '（' + text + '）', tool: (name) => `工具「${name}」`, sep: '：' },
  en: { session: 'Session', turnEnd: 'Turn finished', approval: 'Waiting for your approval', question: 'Waiting for your answer', planReview: 'Plan awaiting approval', attention: 'Needs your action', approvalTitle: 'Requesting permission', questionTitle: 'Waiting for your answer', planTitle: 'Plan awaiting review', attentionTitle: 'Needs your action',
    errorTitle: 'Generation failed', truncatedTitle: 'Output truncated', error: 'The turn ended abnormally', truncated: 'Reached the output token limit',
    questionNo: (index, count) => `${index}/${count}`, options: (count) => `${count} options`, wrap: (text) => ' (' + text + ')', tool: (name) => `tool "${name}"`, sep: ': ' },
};
const notificationLocale = (active) => typeof active === 'string' && /^zh/iu.test(active) ? 'zh' : 'en';
const copyOf = (locale) => NOTIFICATION_COPY[notificationLocale(locale?.active)];

// `displayReason` arrives as a localized text map and is rendered through the
// page's locale service. A resolver that throws or answers with a non-string
// leaves the field empty so the next fallback wins.
const notificationResolved = (value, resolveText) => typeof value === 'string' ? value : value === null || typeof value !== 'object' || typeof resolveText !== 'function' ? '' : textOf(attempt(() => resolveText(value), ''));
const firstText = (first, keys) => keys.map((key) => first[key]).find((value) => typeof value === 'string' && value.trim()) ?? '';
const DETAIL_BUILDERS = {
  approval(pending, copy, { resolveText }) {
    const reason = (notificationResolved(pending.displayReason, resolveText) || notificationResolved(pending.reason, resolveText)).trim(), tool = typeof pending.toolName === 'string' ? pending.toolName.trim() : '';
    return notificationText([tool ? copy.tool(tool) : '', reason].filter(Boolean).join(copy.sep), NOTIFICATION_DETAIL_LIMIT); },
  question(pending, copy) {
    // A question with several parts or options says so after the text. The suffix
    // is built from the first question only, matching what the text shows.
    const questions = Array.isArray(pending.questions) ? pending.questions : [], first = questions[0] ?? {}, options = Array.isArray(first.options) ? first.options.length : 0;
    const parts = [questions.length > 1 ? copy.questionNo(1, questions.length) : '', options > 0 ? copy.options(options) : ''].filter(Boolean);
    return notificationText(firstText(first, ['question', 'header']), NOTIFICATION_DETAIL_LIMIT) + (parts.length > 0 ? copy.wrap(parts.join(' · ')) : ''); },
  'plan-review'(pending) {
    const first = (Array.isArray(pending.questions) ? pending.questions[0] : null) ?? {}, detail = typeof first.detail === 'string' ? first.detail : '';
    const line = detail.split(/\r?\n/u).map((value) => value.replace(/^#+\s*/u, '').trim()).find(Boolean) ?? '';
    return notificationText(line || firstText(first, ['header', 'question']), NOTIFICATION_DETAIL_LIMIT); },
};
function notificationDetailOf(pending, kind, options = {}) {
  if (!pending || typeof pending !== 'object') return '';
  const copy = kind === 'approval' || kind === 'question' ? NOTIFICATION_COPY[notificationLocale(attempt(() => options.localeOf?.()?.active, null))] : null;
  return Object.hasOwn(DETAIL_BUILDERS, kind) ? DETAIL_BUILDERS[kind](pending, copy, options) : (typeof pending.kind === 'string' ? pending.kind : ''); }

// Snapshot-driven transition detector. Any first snapshot seeds the baseline so a
// page that opens long after a Turn ended does not replay history.
export function createSessionNotificationMonitor({ status, list, report, resolveText, localeOf, readTurnEnd }) {
  let previous = new Map(), seeded = false, disposed = false;
  const rowOf = (sessionId) => attempt(() => list?.getSnapshot?.()?.byId?.[sessionId], null);
  const readTitle = (sessionId) => textOf(rowOf(sessionId)?.displayTitle), isViewing = (sessionId) => (rowOf(sessionId)?.retainedBy?.mainView ?? 0) > 0;
  // A framing Shell that cannot receive this event must not break the page.
  const emit = (payload) => { if (disposed || typeof report !== 'function') return; attempt(() => report({ ...payload, title: notificationText(payload.title), detail: notificationText(payload.detail), viewing: payload.viewing === true })); };
  // A settling Turn has no content in the status store; ask the Host for the last
  // reply text and the end reason, but never hold the notification hostage to it.
  const fieldText = (value) => notificationText(typeof value === 'string' ? value : '', NOTIFICATION_DETAIL_LIMIT);
  const emitTurnEnd = (sessionId, turn) => emit({ event: 'turn-end', kind: 'turn-end', sessionId, title: readTitle(sessionId), detail: fieldText(turn?.text),
    reason: typeof turn?.reason === 'string' && NOTIFICATION_REASONS.has(turn.reason) ? turn.reason : 'completed', error: fieldText(turn?.error), textKnown: turn !== null && typeof turn === 'object', viewing: isViewing(sessionId) });
  const reportTurnEnd = (sessionId) => {
    if (typeof readTurnEnd !== 'function') return emitTurnEnd(sessionId, null);
    let settled = false, timer;
    const finish = (turn) => { if (settled) return; settled = true; if (timer !== undefined) clearTimeout(timer); emitTurnEnd(sessionId, turn); };
    try { Promise.resolve(readTurnEnd(sessionId)).then(finish, () => finish(null)); } catch { finish(null); } timer = setTimeout(() => finish(null), NOTIFICATION_TURN_END_WAIT); };
  const sync = () => {
    if (disposed) return; const snapshot = attempt(() => status?.getSnapshot?.(), null);
    // Duck-typed so a page whose Map constructor differs from the Shell's still reports.
    if (!snapshot || typeof snapshot.forEach !== 'function') return; const next = new Map();
    for (const [sessionId, value] of snapshot) {
      if (typeof sessionId !== 'string' || !NOTIFICATION_ID.test(sessionId) || !value || typeof value !== 'object') continue;
      const pending = value.pendingInteraction, pendingKey = typeof pending?.key === 'string' ? pending.key : null, running = value.running === true;
      next.set(sessionId, { running, pendingKey }); if (!seeded) continue;
      const before = previous.get(sessionId); if (pending && pendingKey !== before?.pendingKey) {
        const kind = PENDING_KINDS.has(pending.kind) ? pending.kind : 'attention'; emit({ event: 'attention', kind, sessionId, title: readTitle(sessionId), detail: notificationDetailOf(pending, kind, { resolveText, localeOf }), viewing: isViewing(sessionId) });
      } else if (!pending && running === false && before?.running === true && rowOf(sessionId)?.origin !== 'subagent') reportTurnEnd(sessionId);
    }
    previous = next; seeded = true; };
  const unsubscribe = attempt(() => typeof status?.subscribe === 'function' ? status.subscribe(sync) ?? (() => {}) : () => {}, () => {});
  // A failed baseline leaves the monitor unseeded and silent.
  attempt(sync);
  return { dispose() { if (disposed) return; disposed = true;
    // Detaching from a disposed status source is best effort.
    attempt(() => unsubscribe()); previous.clear(); } };
}

// Login redirects drop the query but keep the fragment, so the framing Shell also
// advertises its origin there. Only this exact parameter is read.
const locationParts = (window) => [window?.location?.search, (window?.location?.hash ?? '').slice(1)];
function declaredParentOrigin(window) {
  const pattern = /^[a-z][a-z0-9+.-]{1,31}:\/\/[^\s/?#@]{1,255}$/u;
  for (const value of locationParts(window)) {
    // The other source may still carry the parameter.
    const origin = typeof value === 'string' && value.length > 0 && value.length <= 8192 ? attempt(() => new URLSearchParams(value).get('workspaceShellParentOrigin'), null) : null;
    if (typeof origin === 'string' && pattern.test(origin)) return origin;
  }
  return null;
}
const embeddedWindow = (window) => attempt(() => window.parent !== window, false);
// Only a parseable location counts.
const embeddedPage = (window) => embeddedWindow(window) || locationParts(window).some((value) => typeof value === 'string' && attempt(() => new URLSearchParams(value).get('workspaceShellEmbedded'), null) === '1');

// A Desktop Web Guest is a <webview>: it is its own top-level document, so
// `window.parent === window` and postMessage cannot reach the embedder. Both
// transports therefore share one payload; the embedder listens to console output
// and drives navigation with executeJavaScript.
const NOTIFICATION_CONSOLE_MARKER = '__workspace-shell-notification__';
const OPEN_SESSION_GLOBAL = '__workspaceShellOpenSession';
const emptyBridge = () => Object.freeze({ dispose() {} });

// Embedded side: report transitions and answer the framing Shell's open request.
// An iframe uses postMessage in both directions; a webview reports through the
// console marker and exposes one validated navigation entry point.
export function createGuestNotificationBridge({ window, ctx }) {
  if (!embeddedPage(window)) return emptyBridge();
  const embedded = embeddedWindow(window), parentOrigin = embedded ? declaredParentOrigin(window) : null;
  if (embedded && !parentOrigin) return emptyBridge();
  // The Shell Client and the remote companion may both load in one page; only the
  // first one installs a bridge, so one transition is never reported twice.
  const marker = '__workspaceShellNotificationBridge';
  // A window that refuses the marker still gets a working bridge.
  let marked = false;
  try { if (window[marker] === true) marked = true; else window[marker] = true; } catch {}
  if (marked) return emptyBridge();
  let disposed = false;
  // Reading the dotted service before its injection throws in DSH 0.3, and a
  // caller that only owns the base service still gets a usable bridge.
  const sessionStatus = attempt(() => ctx?.uiSession?.sessionStatus, undefined);
  // A parent that navigated away has no channel left.
  const post = (message) => attempt(() => window.parent.postMessage(message, parentOrigin));
  const report = (payload) => { if (disposed) return;
    if (embedded) return post({ type: NOTIFICATION_EVENT, version: NOTIFICATION_VERSION, ...payload });
    // A console that refuses the write has no other upward channel.
    attempt(() => window.console?.log?.(NOTIFICATION_CONSOLE_MARKER + JSON.stringify({ type: NOTIFICATION_EVENT, version: NOTIFICATION_VERSION, ...payload }))); };
  const monitor = createSessionNotificationMonitor({ status: sessionStatus, list: ctx?.sessions?.list, report }), seen = new Set();
  const open = (sessionId) => !(disposed || typeof sessionId !== 'string' || !NOTIFICATION_ID.test(sessionId)) && attempt(() => { ctx?.uiWorkspace?.openSession(sessionId); return true; }, false);
  const onMessage = (event) => { if (disposed) return;
    // Malformed frames and navigation races both leave the page usable.
    attempt(() => {
      if (event.source !== window.parent || event.origin !== parentOrigin) return;
      const request = validOpenSessionRequest(event.data);
      if (!request || seen.has(request.requestId)) return;
      seen.add(request.requestId); if (seen.size > 64) seen.delete(seen.values().next().value);
      open(request.sessionId);
    }); };
  // The embedder calls this with executeJavaScript; the value never comes from a
  // frame or URL, and the identifier check keeps the call single-valued.
  const exposed = !embedded && attempt(() => { window[OPEN_SESSION_GLOBAL] = open; return window[OPEN_SESSION_GLOBAL] === open; }, false);
  let listening = embedded && attempt(() => { window.addEventListener('message', onMessage); return true; }, false);
  const remove = () => {
    // Detaching from a torn-down window is best effort.
    if (listening) { listening = false; attempt(() => window.removeEventListener('message', onMessage)); }
    // A foreign replacement is not removed.
    if (exposed) attempt(() => window[OPEN_SESSION_GLOBAL] === open && Reflect.deleteProperty(window, OPEN_SESSION_GLOBAL)); };
  return Object.freeze({ dispose() {
    if (disposed) return; disposed = true; monitor.dispose(); remove(); seen.clear();
    // The page is going away with the bridge.
    attempt(() => window[marker] === true && Reflect.deleteProperty(window, marker));
  } });
}

// Top-level side: decides whether the user is already looking at the Session, and
// otherwise shows one native notification per Session. The tag keeps a burst of
// events for one Session at a single notification.
export function createNotificationCenter({ window, document, workspace, localeOf, openLocalSession, NotificationCtor, log }) {
  const Ctor = NotificationCtor ?? (typeof window?.Notification === 'function' ? window.Notification : null), live = new Map();
  let windowFocused = true, disposed = false, warned = false;
  // Diagnostics never change delivery.
  const warnOnce = (message, error) => { if (warned) return; warned = true; attempt(() => typeof log === 'function' ? log(message, error) : console.warn('workspace-shell notifications: ' + message, error)); };
  const isFocused = () => windowFocused === true && attempt(() => document?.visibilityState !== 'hidden', true);
  // The framing page must not notify for the exact Session the user is reading.
  const suppressed = (entry) => isFocused() && workspace.tabs.getSnapshot().activeId === entry.tabId && entry.viewing;
  // The title is the Session name, plus what the notification is about. A Turn
  // that failed or was cut short says so in the title, matching the answer text
  // that would otherwise hide the failure.
  const titleOf = (entry, copy) => {
    const suffix = entry.kind === 'turn-end' ? (entry.reason === 'error' ? copy.errorTitle : entry.reason === 'max-tokens' ? copy.truncatedTitle : '')
      : entry.kind === 'approval' ? copy.approvalTitle : entry.kind === 'question' ? copy.questionTitle : entry.kind === 'plan-review' ? copy.planTitle : copy.attentionTitle;
    return (textOf(entry.title).trim() || copy.session) + (suffix ? ' · ' + suffix : ''); };
  // The body carries the content itself: the final reply text for a finished
  // Turn, the failure for an errored one, and the ask for an interaction. The
  // scenario wording is only a fallback when there is nothing else to show.
  const bodyOf = (entry, copy) => {
    const detail = textOf(entry.detail).trim(); if (entry.kind === 'turn-end') return entry.reason === 'error' ? textOf(entry.error).trim() || detail || copy.error : entry.reason === 'max-tokens' ? copy.truncated : detail || copy.turnEnd;
    return detail || (copy[{ approval: 'approval', question: 'question', 'plan-review': 'planReview' }[entry.kind]] ?? copy.attention); };
  // The click has to bring the tab forward first: a notification for a background
  // Session must land on the Session, not leave the user on whatever tab is active.
  const openTarget = (entry) => {
    // Window activation is best effort and never blocks navigation.
    attempt(() => window.focus?.());
    Promise.resolve().then(() => workspace.activate(entry.tabId)).then((active) => {
      if (active === false) return; if (entry.tabId !== 'local') return workspace.openSessionInTab(entry.tabKey, entry.sessionId);
      // A Session that cannot open leaves the page where it was.
      attempt(() => openLocalSession?.(entry.sessionId));
    }, () => {}); };
  const show = (entry) => { if (disposed || !Ctor) return;
    // A finished Turn with nothing to quote has nothing to say. A bare "Turn
    // finished" box is noise; a failure still notifies without reply text.
    if (entry.kind === 'turn-end' && entry.reason !== 'error' && entry.reason !== 'max-tokens' && !textOf(entry.detail).trim() && entry.textKnown === true) return;
    if (suppressed(entry)) return; if (attempt(() => Ctor.permission, undefined) === 'denied') return warnOnce('notification permission is denied');
    const copy = copyOf(localeOf?.()); let notification; const title = titleOf(entry, copy);
    try { notification = new Ctor(title, { body: bodyOf(entry, copy), tag: NOTIFICATION_TAG + entry.sessionId }); } catch (error) { return warnOnce('notification unavailable', error); }
    // A stale notification is already gone.
    const previous = live.get(entry.sessionId); if (previous && previous !== notification) attempt(() => previous.close());
    live.set(entry.sessionId, notification); const forget = () => live.get(entry.sessionId) === notification && live.delete(entry.sessionId);
    // Some implementations expose read-only event slots; delivery already happened.
    // Closing before navigation keeps the list tidy.
    attempt(() => {
      notification.onclick = () => { attempt(() => notification.close()); forget(); openTarget(entry); };
      notification.onclose = () => { forget(); }; }); };
  const resolveEntry = (payload, tabKey) => {
    const tab = workspace.tabs.getSnapshot().tabs.find((candidate) => candidate.key === tabKey);
    return tab ? { ...payload, tabId: tab.id, tabKey: tab.key } : null; };
  const reportHost = (payload) => {
    const value = notificationObject(payload); if (value) show({ ...value, tabId: 'local', tabKey: 'local' }); };
  const reportGuest = (tabKey, data) => {
    const payload = validNotificationEvent(data), entry = payload && typeof tabKey === 'string' ? resolveEntry(payload, tabKey) : null;
    if (entry) show(entry); };
  const onFocus = () => { windowFocused = true; }, onBlur = () => { windowFocused = false; };
  windowFocused = attempt(() => typeof document?.hasFocus === 'function' ? document.hasFocus() : true, true);
  let listening = attempt(() => { window?.addEventListener?.('focus', onFocus); window?.addEventListener?.('blur', onBlur); return true; }, false);
  return Object.freeze({ reportHost, reportGuest, dispose() {
    if (disposed) return; disposed = true;
    if (listening) {
      // A torn-down window has no listeners left to remove.
      attempt(() => { window?.removeEventListener?.('focus', onFocus); window?.removeEventListener?.('blur', onBlur); });
    }
    // Each notification closes independently.
    for (const notification of live.values()) attempt(() => notification.close());
    live.clear(); } });
}
