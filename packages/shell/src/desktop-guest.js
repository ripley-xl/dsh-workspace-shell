// Origin-checked scalar channel shared by the Native and browser Guests. The guest
// companion answers a random request id; the parent never evaluates guest script.
const WORKSPACE_SHELL_CWD_REQUEST = 'workspace-shell-cwd-request', WORKSPACE_SHELL_CWD_RESPONSE = 'workspace-shell-cwd-response';
const WORKSPACE_SHELL_CWD_VERSION = 1, WORKSPACE_SHELL_CWD_TIMEOUT = 1000;
const WORKSPACE_SHELL_CWD_PARENT_ORIGIN = 'workspaceShellParentOrigin', WORKSPACE_SHELL_CWD_REQUEST_ID = /^[A-Za-z0-9_-]{16,128}$/;
const WORKSPACE_SHELL_NOTIFICATION_EVENT = 'workspace-shell-notification', WORKSPACE_SHELL_NOTIFICATION_VERSION = 1;
// A Desktop Guest is a <webview> and has no parent frame, so it reports through
// console output; the embedder pulls navigation commands in with executeJavaScript.
const WORKSPACE_SHELL_NOTIFICATION_MARKER = '__workspace-shell-notification__';
const WORKSPACE_SHELL_OPEN_SESSION_GLOBAL = '__workspaceShellOpenSession', WORKSPACE_SHELL_RESTART_GLOBAL = '__workspaceShellRestartHost';
const WORKSPACE_SHELL_RESTART_MODES = new Set(['now', 'wait']);
const WORKSPACE_SHELL_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/, WORKSPACE_SHELL_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
// A serialized origin: scheme://host[:port] with no credentials, path, query or fragment.
const WORKSPACE_SHELL_ORIGIN = /^[a-z][a-z0-9+.-]{1,31}:\/\/[^\s/?#@]{1,255}$/;
const ERROR_CODES = {
  acquire: 'DESKTOP_GUEST_ACQUIRE_FAILED', externalUrl: 'DESKTOP_GUEST_EXTERNAL_URL_REJECTED', lease: 'DESKTOP_GUEST_LEASE_INVALID', load: 'DESKTOP_GUEST_LOAD_FAILED',
  open: 'DESKTOP_GUEST_OPEN_FAILED', release: 'DESKTOP_GUEST_RELEASE_FAILED', render: 'DESKTOP_GUEST_RENDER_GONE', url: 'DESKTOP_GUEST_INVALID_URL', workspace: 'DESKTOP_GUEST_INVALID_WORKSPACE',
};
// A remote Guest is reached through the manager's SSH port forward. When that
// channel drops just as a tab starts loading, the forward is restored on the
// same local port by auto-reconnect a moment later. Retry only transient
// transport errors on the initial load; HTTP, certificate or TLS failures and
// renderer crashes still fail closed with the fixed error code.
const TRANSIENT_LOAD_ERRORS = new Set([-7, -21, -100, -101, -102, -103, -324]);
const LOAD_RETRY_DELAYS = [400, 800, 1600];
const CWD = { request: WORKSPACE_SHELL_CWD_REQUEST, response: WORKSPACE_SHELL_CWD_RESPONSE, version: WORKSPACE_SHELL_CWD_VERSION, timeout: WORKSPACE_SHELL_CWD_TIMEOUT };
const validParentOrigin = (value) => typeof value === 'string' && WORKSPACE_SHELL_ORIGIN.test(value);
const validCwd = (value) => typeof value === 'string' && value.length <= 4096 && !value.includes('\u0000') && value.trim() ? value : null;
const abortedLoad = (error) => error?.errorCode === -3 || error?.code === -3;
const unavailable = () => ({ ok: false, code: 'HOST_RESTART_UNAVAILABLE' });
const validHttpUrl = (value) => {
  if (typeof value !== 'string' || !URL.canParse(value)) return false;
  const p = new URL(value);
  return ['http:', 'https:'].includes(p.protocol) && !p.username && !p.password;
};
const guestOriginOf = (value) => validHttpUrl(value) && validParentOrigin(new URL(value).origin) ? new URL(value).origin : null;
// The Guest answers with its own outcome. Anything else (an older Guest without
// the entry point, a torn-down document) reads as "unavailable".
function restartOutcome(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return unavailable();
  return value.ok === true ? { ok: true } : { ok: false, code: typeof value.code === 'string' && WORKSPACE_SHELL_CODE.test(value.code) ? value.code : 'HOST_RESTART_UNAVAILABLE' };
}

export function createDesktopGuest({
  document, window, bridge, container, workspaceKey, url, signal,
  onReady, onError, openExternal, onGuestEvent, parentOrigin,
}) {
  const timers = window ?? globalThis;
  // Origin the embedded workspace is expected to keep. The parent origin is advertised to
  // the guest separately, so a guest on another origin is never trusted for cwd.
  const channelOrigin = guestOriginOf(url);
  const parentTarget = validParentOrigin(parentOrigin) ? parentOrigin : validParentOrigin(window?.location?.origin) ? window.location.origin : channelOrigin;
  let pendingCwd = null, closed = false, invalidated = false, visible = true, ready = false, loadStarted = false, loadAborted = false;
  let loadAttempts = 0, loadRetryTimer = null;
  let webview = null, listeners = [], acquirePromise = null, startPromise = null, closePromise = null, knownLease = null, channelDetach = null, loadTarget = null, unsubscribeOpen = null;

  // Consumer callbacks cannot interrupt guest cleanup.
  const callSafely = (callback, value) => { if (typeof callback === 'function') try { const result = callback(value); if (result?.then) Promise.resolve(result).catch(() => {}); return result; } catch {} };
  const settleCwd = (value) => {
    const pending = pendingCwd;
    if (!pending) return;
    pendingCwd = null;
    // A dead timer must still settle the pending request.
    callSafely(() => timers.clearTimeout(pending.timer));
    return pending.resolve(value);
  };

  // The answering origin is the guest document's own origin, and it must still belong to
  // the origin the workspace opened; a third-party navigation ends the channel silently.
  const guestOriginNow = () => callSafely(() => typeof webview?.getURL === 'function' ? guestOriginOf(webview.getURL()) : null) ?? null;
  const guestCurrent = () => !(closed || invalidated || !ready || !webview?.isConnected);

  // One channel carries both replies and unsolicited guest events. A frame counts only
  // while it comes from this guest's contentWindow, from the guest's own origin, and
  // while the guest is still current.
  // Malformed events and revoked cross-origin access stay indistinguishable.
  const onChannelMessage = (event) => callSafely(() => {
    if (!guestCurrent() || event.source !== webview.contentWindow || event.origin !== channelOrigin || guestOriginNow() !== channelOrigin) return;
    const data = event?.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    if (data.type === WORKSPACE_SHELL_NOTIFICATION_EVENT) return data.version === WORKSPACE_SHELL_NOTIFICATION_VERSION && callSafely(onGuestEvent, data);
    const pending = pendingCwd;
    if (pending && data.type === CWD.response && data.version === CWD.version && data.requestId === pending.requestId) settleCwd(validCwd(data.cwd));
  });

  const shutdown = (code) => {
    if (closePromise) return closePromise;
    if (code !== undefined) {
      if (closed) return Promise.resolve();
      invalidated = true, callSafely(onError, { code });
      if (closePromise) return closePromise;
    }
    closed = true, invalidated = true, ready = false, loadStarted = true;
    closePromise = Promise.resolve().then(async () => {
      // Unexpected cleanup failures must not skip the native lease release.
      settleCwd(null);
      if (loadRetryTimer !== null) {
        callSafely(() => timers.clearTimeout(loadRetryTimer));
        loadRetryTimer = null;
      }
      // Cleanup continues with the guest DOM and native lease.
      callSafely(channelDetach);
      channelDetach = null;
      // Continue with the remaining owned resources.
      callSafely(() => signal?.removeEventListener?.('abort', onAbort));
      // Continue with DOM listeners and removal.
      callSafely(unsubscribeOpen);
      unsubscribeOpen = null;
      const current = webview;
      webview = null, ready = false;
      for (const [name, listener] of listeners.splice(0)) {
        // Each listener gets its own removal attempt.
        callSafely(() => current?.removeEventListener(name, listener));
      }
      // Native release still runs after DOM removal failures.
      callSafely(() => current && (typeof current.remove === 'function' ? current.remove() : current.parentNode?.removeChild(current)));
      // A failed acquire has no lease unless one was already recorded.
      await acquirePromise?.catch(() => {});
      if (knownLease !== null) try { await bridge.release(knownLease); } catch { callSafely(onError, { code: ERROR_CODES.release }); }
    });
    return closePromise;
  };
  const dispose = () => shutdown();
  const onAbort = () => { void dispose(); };

  const transientLoadFailure = (error) => {
    const code = typeof error === 'number' ? error : error?.errorCode ?? error?.errno ?? error?.code;
    return TRANSIENT_LOAD_ERRORS.has(Number(code));
  };
  const retryLoad = (error, current) => {
    if (closed || invalidated || webview !== current || !transientLoadFailure(error)) return false;
    // A failed navigation normally reports both did-fail-load and a rejected
    // loadURL promise; only one retry timer may be scheduled for the attempt.
    if (loadRetryTimer !== null) return true;
    const delay = LOAD_RETRY_DELAYS[loadAttempts - 1];
    if (delay === undefined) return false;
    loadRetryTimer = timers.setTimeout(() => {
      loadRetryTimer = null;
      if (closed || invalidated || webview !== current) return;
      startLoad(current);
    }, delay);
    return true;
  };
  const startLoad = (current) => {
    loadAttempts += 1;
    let loading;
    try { loading = current.loadURL(loadTarget ?? url); } catch (error) {
      if (!abortedLoad(error) && !retryLoad(error, current)) shutdown(ERROR_CODES.load);
      return;
    }
    Promise.resolve(loading).then(() => {
      if (!closed && !invalidated && !loadAborted && webview === current) ready = true, callSafely(onReady);
    }).catch((error) => {
      if (abortedLoad(error) || closed) return;
      if (!retryLoad(error, current)) shutdown(ERROR_CODES.load);
    });
  };
  const onDomReady = () => {
    if (closed || invalidated || loadStarted || !webview) return;
    loadStarted = true;
    startLoad(webview);
  };
  const onExternalRequest = (requestedUrl) => {
    if (closed || invalidated) return;
    callSafely(validHttpUrl(requestedUrl) ? openExternal : onError, validHttpUrl(requestedUrl) ? requestedUrl : { code: ERROR_CODES.externalUrl });
  };
  // Navigation makes any in-flight response belong to the previous document.
  const onNavigated = () => { if (!closed && !invalidated) settleCwd(null); };

  // Webview DOM events pass one object; older signatures pass the message as a
  // separate argument. Accept both without depending on the Electron version.
  // Malformed console output and a torn-down Guest both mean "no event".
  const onConsoleMessage = (event, _level, argument) => callSafely(() => {
    const message = typeof event?.message === 'string' ? event.message : (typeof argument === 'string' ? argument : '');
    if (!message.startsWith(WORKSPACE_SHELL_NOTIFICATION_MARKER) || !guestCurrent()) return;
    const data = JSON.parse(message.slice(WORKSPACE_SHELL_NOTIFICATION_MARKER.length));
    if (data && typeof data === 'object' && !Array.isArray(data) && data.type === WORKSPACE_SHELL_NOTIFICATION_EVENT && data.version === WORKSPACE_SHELL_NOTIFICATION_VERSION) callSafely(onGuestEvent, data);
  });

  const createWebview = (raw) => {
    const current = document.createElement('webview');
    webview = current;
    for (const [name, value] of Object.entries({
      partition: raw.partition, name: raw.lease, src: `about:blank#${raw.lease}`, allowpopups: '', webpreferences: 'sandbox=yes,contextIsolation=yes,nodeIntegration=no,nodeIntegrationInWorker=no,nodeIntegrationInSubFrames=no',
    })) current.setAttribute(name, value);
    Object.assign(current.style, {
      border: '0', display: 'flex', height: '100%', minHeight: '0', minWidth: '0',
      pointerEvents: visible ? 'auto' : 'none', visibility: visible ? 'visible' : 'hidden', width: '100%',
    });
    listeners = [
      ['dom-ready', onDomReady], ['console-message', onConsoleMessage],
      ['did-fail-load', (event) => {
        if (event?.isMainFrame !== true) return;
        if (event.errorCode !== -3) {
          if (!retryLoad(event.errorCode, webview)) shutdown(ERROR_CODES.load);
          return;
        }
        if (typeof event.validatedURL === 'string' && URL.canParse(event.validatedURL) && URL.canParse(url) && new URL(event.validatedURL).href === new URL(url).href) loadAborted = true;
      }],
      ['render-process-gone', () => shutdown(ERROR_CODES.render)], ['did-navigate', onNavigated], ['did-navigate-in-page', onNavigated],
    ];
    for (const [name, listener] of listeners) current.addEventListener(name, listener);
    try { window?.addEventListener?.('message', onChannelMessage); channelDetach = () => window?.removeEventListener?.('message', onChannelMessage); } catch { channelDetach = null; }
    unsubscribeOpen = bridge.onOpenRequested(raw.lease, onExternalRequest) ?? null;
    if (parentTarget) loadTarget = callSafely(() => { const target = new URL(url); target.searchParams.set(WORKSPACE_SHELL_CWD_PARENT_ORIGIN, parentTarget); return target.href; }) ?? url;
    container.appendChild(current);
  };

  const runStart = async () => {
    if (closed) return;
    if (typeof workspaceKey !== 'string' || workspaceKey.length === 0 || workspaceKey.length > 4096) return shutdown(ERROR_CODES.workspace);
    if (!validHttpUrl(url)) return shutdown(ERROR_CODES.url);
    if (signal?.aborted) return dispose();
    signal?.addEventListener?.('abort', onAbort, { once: true });
    acquirePromise = Promise.resolve().then(() => bridge.acquire(workspaceKey)).then((value) => {
      if (typeof value?.lease === 'string' && value.lease.length > 0) knownLease = value.lease;
      return value;
    });
    let raw;
    try { raw = await acquirePromise; } catch { if (!closed) await shutdown(ERROR_CODES.acquire); return; }
    if (closed) return;
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw) || typeof raw.lease !== 'string' || raw.lease.length === 0 || typeof raw.partition !== 'string' || raw.partition.length === 0) return shutdown(ERROR_CODES.lease);
    try { createWebview(raw); } catch { await shutdown(ERROR_CODES.open); }
  };

  const start = () => startPromise ?? (closed ? closePromise ?? Promise.resolve() : startPromise = Promise.resolve().then(runStart));
  const setVisible = (value) => {
    visible = value === true;
    if (webview) Object.assign(webview.style, { visibility: visible ? 'visible' : 'hidden', pointerEvents: visible ? 'auto' : 'none' });
    // Visibility changes do not depend on the guest focus implementation.
    if (!visible && typeof webview?.blur === 'function') callSafely(() => webview.blur());
  };
  const focus = () => { if (visible && guestCurrent() && typeof webview.focus === 'function') webview.focus(); };
  const resize = () => {};

  const getWorkingDirectory = async () => {
    const current = webview, lease = knownLease;
    if (!guestCurrent() || !lease || pendingCwd || !channelOrigin || guestOriginNow() !== channelOrigin) return null;
    const requestId = callSafely(() => window?.crypto?.randomUUID?.());
    if (typeof requestId !== 'string' || !WORKSPACE_SHELL_CWD_REQUEST_ID.test(requestId)) return null;
    const target = callSafely(() => current.contentWindow);
    if (!target || typeof target.postMessage !== 'function') return null;
    // A reply is trusted only when it comes from this guest's contentWindow, from the
    // guest's own origin, for this request id, while the guest is still current.
    const value = await new Promise((resolve) => {
      pendingCwd = { requestId, resolve, timer: undefined };
      try {
        pendingCwd.timer = timers.setTimeout(() => settleCwd(null), CWD.timeout);
        // A guest that cannot receive the request reports no value.
        target.postMessage({ type: CWD.request, version: CWD.version, requestId }, channelOrigin);
      } catch { settleCwd(null); }
    });
    if (closed || invalidated || !ready || webview !== current || knownLease !== lease) return null;
    return guestOriginNow() === channelOrigin ? validCwd(value) : null;
  };

  // Ask the guest to show one Session. The identifier is checked here and the
  // value is JSON-encoded into the call, so the Guest receives exactly one string.
  // The request is one-way: a stale request after navigation does nothing.
  const openSession = (sessionId) => {
    if (!guestCurrent() || typeof sessionId !== 'string' || !WORKSPACE_SHELL_SESSION_ID.test(sessionId)) return false;
    let executing;
    try { executing = webview.executeJavaScript(WORKSPACE_SHELL_OPEN_SESSION_GLOBAL + '(' + JSON.stringify(sessionId) + ')', false); } catch { return false; }
    if (executing && typeof executing.catch === 'function') executing.catch(() => {});
    return true;
  };

  // Restart runs inside the Guest: only that document can call the Host's own
  // restart route, and it reloads itself once the Host is back. The Guest's
  // return value is the outcome; an older Guest without the entry point rejects
  // the call, which reads as "unavailable" here.
  const restartHost = async (mode) => {
    const current = webview, lease = knownLease;
    if (!guestCurrent() || !lease) return unavailable();
    if (!WORKSPACE_SHELL_RESTART_MODES.has(mode)) return { ok: false, code: 'HOST_RESTART_INVALID_MODE' };
    if (!channelOrigin || guestOriginNow() !== channelOrigin) return unavailable();
    let value;
    try { value = await current.executeJavaScript(WORKSPACE_SHELL_RESTART_GLOBAL + '(' + JSON.stringify(mode) + ')', false); } catch { return unavailable(); }
    if (closed || invalidated || webview !== current || knownLease !== lease) return unavailable();
    return restartOutcome(value);
  };

  return { start, setVisible, focus, resize, getWorkingDirectory, openSession, restartHost, dispose };
}
