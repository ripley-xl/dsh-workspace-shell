// DSH 0.3 removed `ctx.connection.authenticatedUrl`: the process launch token is
// private to the mounted authentication provider (Token for a Web Host, Desktop's
// private cookie elsewhere). The public replacement is `webserver/entry-url`:
// when the Web App announces itself it hands every listener the advertised base
// URL and a list the providers append signed entry URLs to. Capture this Host's
// own signed entry so a Guest can publish a usable card and hand a page URL to
// another window without re-deriving DSH's private credential.

const cleanOrigin = (value) => {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url;
  } catch {
    return null;
  }
};

const originOf = (origin) => {
  let value;
  try { value = typeof origin === 'function' ? origin() : origin; } catch { return null; }
  const parsed = cleanOrigin(value);
  return parsed ? { key: parsed.origin, clean: parsed.href.replace(/\/+$/u, '') + '/' } : null;
};

/**
 * Track the signed entry URLs the mounted authentication provider contributes.
 *
 * The listener only reads the entry list: the launcher and anything else that
 * opens a browser keep owning their own entries. `url()` is always safe to call;
 * it falls back to the clean origin when no provider signed a URL (a Desktop
 * Host authenticates through its private cookie instead) and resolves the origin
 * on every call, so a plugin that mounts before the Web Server can install the
 * listener first and learn its origin later.
 *
 * @param {object} ctx Host context that can subscribe to events.
 * @param {string | (() => string | null | undefined)} origin A clean origin such
 *   as `http://127.0.0.1:51234/`, or a getter when the Web Server mounts later.
 */
export function createAuthenticatedUrlSource(ctx, origin) {
  const captured = new Map();
  let announced = false;
  let settle;
  const ready = new Promise((resolve) => { settle = resolve; });
  const read = (entries) => {
    if (!Array.isArray(entries)) return;
    for (const entry of entries) {
      if (typeof entry?.url !== 'string') continue;
      let url;
      try { url = new URL(entry.url); } catch { continue; }
      // An entry identical to the clean page URL carries no credential.
      if (!url.search) continue;
      if (!captured.has(url.origin)) captured.set(url.origin, url.href);
    }
  };
  // The signing provider's listener may run after this one inside the same
  // synchronous emit, so read the settled list on a microtask.
  const listener = (baseUrl, entries) => {
    queueMicrotask(() => {
      read(entries);
      if (announced) return;
      announced = true;
      const current = originOf(origin);
      settle(current ? captured.get(current.key) ?? null : null);
    });
  };
  const off = typeof ctx?.on === 'function' ? ctx.on('webserver/entry-url', listener) : undefined;
  return Object.freeze({
    url() {
      const current = originOf(origin);
      if (!current) return null;
      return captured.get(current.key) ?? current.clean;
    },
    captured() {
      const current = originOf(origin);
      return current ? captured.get(current.key) ?? null : null;
    },
    ready,
    dispose() { try { off?.(); } catch { /* Disposal is best effort. */ } },
  });
}

/**
 * Wait until the Web App has announced itself, or a bounded time passes. The
 * answer is the source's current URL; the wait only lets a provider contribute
 * its signed URL before a Guest publishes it.
 */
export function announcedUrl(source, timeoutMs = 5_000) {
  const timeout = new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs);
    if (typeof timer?.unref === 'function') timer.unref();
  });
  return Promise.race([source.ready, timeout]).then(() => source.url());
}
