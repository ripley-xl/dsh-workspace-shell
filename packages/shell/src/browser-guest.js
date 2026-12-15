// Browser Guest for dsh web. An iframe is the whole isolation boundary: no Native
// bridge, no Desktop profile, and no Node, download, or popup surface.
const ERROR_CODES = {
  container: 'BROWSER_GUEST_CONTAINER_UNAVAILABLE', load: 'BROWSER_GUEST_LOAD_FAILED', open: 'BROWSER_GUEST_OPEN_FAILED', url: 'BROWSER_GUEST_INVALID_URL',
};
const CWD = { request: 'workspace-shell-cwd-request', response: 'workspace-shell-cwd-response', version: 1, timeout: 1000, parentOrigin: 'workspaceShellParentOrigin', requestId: /^[A-Za-z0-9_-]{16,128}$/, read: (data) => validCwd(data.cwd), timeoutValue: null };
const RESTART = { request: 'workspace-shell-host-restart-request', response: 'workspace-shell-host-restart-response', version: 1, timeout: 4000, read: restartOutcome, timeoutValue: () => ({ ok: false, code: 'HOST_RESTART_UNAVAILABLE' }) };
const UNAVAILABLE = { ok: false, code: 'HOST_RESTART_UNAVAILABLE' };
const NOTIFY = { type: 'workspace-shell-notification', version: 1, open: 'workspace-shell-open-session' };
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/, ORIGIN_PATTERN = /^[a-z][a-z0-9+.-]{1,31}:\/\/[^\s/?#@]{1,255}$/, CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;
const safe = (callback, value) => {
  // Consumer callbacks cannot interrupt guest cleanup.
  if (typeof callback === 'function') try { const result = callback(value); if (result?.then) Promise.resolve(result).catch(() => {}); return result; } catch {}
};
const loopbackHttpUrl = (value) => {
  if (typeof value !== 'string' || !URL.canParse(value)) return null;
  const p = new URL(value);
  return p.protocol === 'http:' && !p.username && !p.password && ['127.0.0.1', 'localhost', '[::1]'].includes(p.hostname) && p.port ? p : null;
};
const validOrigin = (value) => typeof value === 'string' && ORIGIN_PATTERN.test(value);
const validCwd = (value) => typeof value === 'string' && value.length <= 4096 && !value.includes('\u0000') && value.trim() ? value : null;
// The Guest answers with its own outcome. Anything else (an older Guest without
// the entry point, a torn-down document) reads as "unavailable".
function restartOutcome(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ...UNAVAILABLE };
  return value.ok === true ? { ok: true } : { ok: false, code: typeof value.code === 'string' && CODE_PATTERN.test(value.code) ? value.code : 'HOST_RESTART_UNAVAILABLE' };
}
const requestId = (window) => {
  const value = safe(() => window?.crypto?.randomUUID?.());
  return typeof value === 'string' && CWD.requestId.test(value) ? value : null;
};
const ownOriginOf = (parentOrigin, window) => {
  const origin = validOrigin(parentOrigin) ? parentOrigin : safe(() => window?.location?.origin);
  return validOrigin(origin) ? origin : null;
};

export function createBrowserGuest({ document, window, container, url, signal, onReady, onError, onGuestEvent, parentOrigin }) {
  const timers = window ?? globalThis;
  const target = loopbackHttpUrl(url);
  const ownOrigin = ownOriginOf(parentOrigin, window);
  const state = { closed: false, ready: false, visible: true, attached: false };
  let started = null, disposed = null, frame = null;
  const requests = new Map();

  const frameUrl = target && ownOrigin ? new URL(target.href) : null;
  if (frameUrl) frameUrl.searchParams.set(CWD.parentOrigin, ownOrigin);
  const frameSrc = frameUrl?.href ?? null;
  const frameMatches = () => safe(() => frame?.src === frameSrc) === true;
  const sameOrigin = () => !state.closed && state.ready && Boolean(frame?.isConnected) && frameMatches();
  const settleReq = (key, value) => {
    const current = requests.get(key);
    if (!current) return;
    requests.delete(key);
    // A dead timer must still settle the pending request.
    safe(() => timers.clearTimeout(current.timer));
    current.resolve(value);
  };
  const attachChannel = () => {
    if (state.attached) return;
    try { window?.addEventListener?.('message', onChannelMessage); state.attached = true; } catch { state.attached = false; }
  };

  // One channel carries cwd replies and unsolicited guest events. The framed document
  // must still be the assigned URL; a later navigation is caught by the origin gate.
  // Cross-origin access revocation and malformed events both mean "no value".
  const onChannelMessage = (event) => safe(() => {
    if (!sameOrigin()) return;
    const source = frame?.contentWindow;
    if (!source || event.source !== source || event.origin !== target.origin) return;
    const data = event?.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    if (data.type === NOTIFY.type) return data.version === NOTIFY.version && safe(onGuestEvent, data);
    const key = requests.has('restart') ? 'restart' : 'cwd', protocol = key === 'restart' ? RESTART : CWD;
    const current = requests.get(key);
    if (current && data.type === protocol.response && data.version === protocol.version && data.requestId === current.requestId) settleReq(key, protocol.read(data));
  });

  const dispose = (code) => {
    if (disposed) return disposed;
    if (code !== undefined) { if (state.closed) return; state.closed = true; safe(onError, { code }); if (disposed) return disposed; }
    state.closed = true, state.ready = false;
    settleReq('cwd', null);
    settleReq('restart', { ...UNAVAILABLE });
    // Cleanup continues with the iframe.
    if (state.attached) { state.attached = false; safe(() => window?.removeEventListener?.('message', onChannelMessage)); }
    // Abort removal is best effort.
    safe(() => signal?.removeEventListener?.('abort', onAbort));
    const current = frame;
    frame = null;
    state.ready = false;
    if (current) {
      // Nothing depends on a successful DOM removal here.
      // Removal continues regardless of a stale listener.
      safe(() => current.removeEventListener('load', onLoad));
      // Removal continues regardless of a stale listener.
      safe(() => current.removeEventListener('error', onFrameError));
      // The detached document is already gone.
      safe(() => typeof current.remove === 'function' ? current.remove() : current.parentNode?.removeChild(current));
    }
    disposed = Promise.resolve();
    return disposed;
  };

  // Ready only when the framed document is still the workspace URL we assigned. A later
  // navigation cannot be inspected, so replies are instead gated on event.origin.
  const onLoad = () => { if (!state.closed && frame && !state.ready && frameMatches()) { state.ready = true; safe(onReady); } };
  const onFrameError = () => dispose(ERROR_CODES.load);
  const onAbort = () => { void dispose(); };
  const create = () => {
    if (state.closed) return;
    if (signal?.aborted) { void dispose(); return; }
    if (!frameSrc || !container || typeof container.appendChild !== 'function') return dispose(!frameSrc ? ERROR_CODES.url : ERROR_CODES.container);
    try {
      const current = document.createElement('iframe');
      current.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-modals');
      // Cross-origin frames need an explicit Permissions Policy delegation for
      // the Clipboard API; without it every copy action in the Guest fails.
      current.setAttribute('allow', 'clipboard-write; clipboard-read');
      current.setAttribute('referrerpolicy', 'no-referrer');
      Object.assign(current.style, {
        border: '0', display: 'block', height: '100%', minHeight: '0', minWidth: '0',
        pointerEvents: state.visible ? 'auto' : 'none', visibility: state.visible ? 'visible' : 'hidden', width: '100%',
      });
      frame = current;
      current.addEventListener('load', onLoad);
      current.addEventListener('error', onFrameError);
      container.appendChild(current);
      attachChannel();
      current.src = frameSrc;
      signal?.addEventListener?.('abort', onAbort, { once: true });
    } catch { dispose(ERROR_CODES.open); }
  };
  const start = () => started ??= Promise.resolve().then(create);
  const setVisible = (value) => {
    state.visible = value === true;
    if (frame) Object.assign(frame.style, { visibility: state.visible ? 'visible' : 'hidden', pointerEvents: state.visible ? 'auto' : 'none' });
  };
  const focus = () => {
    if (!state.visible || state.closed || !state.ready || !frame?.isConnected) return;
    // Focus is best effort; a cross-origin document refuses it.
    safe(() => frame.focus?.());
  };

  // CSS sizing owns the frame; there is no separate resize channel.
  const resize = () => {};
  const post = (source, message) => { try { source.postMessage(message, target.origin); return true; } catch { return false; } };
  const guestWindow = (current = frame) => safe(() => {
    const source = current?.contentWindow;
    return source && typeof source.postMessage === 'function' ? source : null;
  }) ?? null;
  const ask = (key, requestIdValue, source, message) => new Promise((resolve) => {
    const spec = key === 'restart' ? RESTART : CWD;
    const timeout = typeof spec.timeoutValue === 'function' ? spec.timeoutValue() : spec.timeoutValue;
    const entry = { requestId: requestIdValue, resolve, timer: null };
    requests.set(key, entry);
    try {
      entry.timer = timers.setTimeout(() => settleReq(key, timeout), spec.timeout);
      attachChannel();
      if (!post(source, message)) settleReq(key, timeout);
    } catch { settleReq(key, timeout); }
  });
  const getWorkingDirectory = async () => {
    const current = frame;
    if (!sameOrigin() || requests.has('cwd')) return null;
    const id = requestId(window), source = id && guestWindow(current);
    const value = source ? await ask('cwd', id, source, { type: CWD.request, version: CWD.version, requestId: id }) : null;
    if (state.closed || frame !== current || !sameOrigin()) return null;
    return validCwd(value);
  };

  // Ask the guest to show one Session; the receiving page verifies the parent origin.
  const openSession = (sessionId) => {
    if (!sameOrigin() || typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) return false;
    const id = requestId(window), source = id && guestWindow();
    return Boolean(source) && post(source, { type: NOTIFY.open, version: NOTIFY.version, requestId: id, sessionId });
  };

  // Restart runs inside the framed Guest: only that document can call the
  // Host's own restart route, and it reloads itself once the Host is back.
  const restartHost = async (mode) => {
    if (!sameOrigin()) return { ...UNAVAILABLE };
    if (!new Set(['now', 'wait']).has(mode)) return { ok: false, code: 'HOST_RESTART_INVALID_MODE' };
    if (requests.has('restart')) return { ok: false, code: 'HOST_RESTART_IN_PROGRESS' };
    const id = requestId(window), source = id && guestWindow();
    if (!source) return { ...UNAVAILABLE };
    return ask('restart', id, source, { type: RESTART.request, version: RESTART.version, requestId: id, mode });
  };

  return { start, setVisible, focus, resize, getWorkingDirectory, openSession, restartHost, dispose };
}
