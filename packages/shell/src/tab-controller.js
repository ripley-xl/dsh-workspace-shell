// The state factory is injected; provider specs and resource handles stay private.
//
// Each run is bound to the public record's frozen identity object. A run is current only
// while that same object is still installed, so retries, close/reopen, and in-place
// launcher replacement invalidate every earlier open, mount, or exit callback.
export function createTabController(state, lifecycle = {}) {
  const kinds = ['profile-ui', 'terminal', 'browser', 'launcher'];
  const providers = new Map(), entries = new Map(), pendingMounts = new Map(), closing = new Set(), pending = new Set();
  let disposed = false, disposal; const noop = () => {}, find = (id) => state.getSnapshot().tabs.find((tab) => tab.id === id);
  const error = (code) => Object.assign(new Error(code), { code }); const safeCode = (value) => {
    let code; try { code = typeof value === 'string' ? value : value?.code; } catch {}
    return typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : 'TAB_FAILED'; };
  const track = (promise) => { const settled = Promise.resolve(promise).catch(noop); pending.add(settled); settled.then(() => pending.delete(settled)); return settled; };
  const call = (handle, method, ...args) => { try { if (typeof handle?.[method] !== 'function') return false; Promise.resolve(handle[method](...args)).catch(noop); return true; } catch { return false; } };

  const current = (run) => !disposed && !run.invalid && entries.get(run.entry.id) === run.entry && run.entry.current === run
    && run.entry.registration.active && providers.get(run.entry.kind) === run.entry.registration && state.isCurrent(run.entry.id, run.identity);
  const activeRun = (id) => { const run = entries.get(id)?.current; return run && current(run) && run.handle ? run : null; };
  const makeRun = (entry, identity) => ({ entry, identity, abort: new AbortController(), invalid: false, started: false, blocked: false, handle: null, release: null, exitNotified: false });
  const newEntry = (id, spec, registration) => ({ id, kind: spec.kind, spec, registration, container: null, current: null, cleanup: Promise.resolve() });
  const abort = (run) => { try { run.abort.abort(); } catch { /* Cleanup must continue even if cancellation throws. */ } };

  const release = (run, handle) => {
    if (run.release || handle == null) return run.release ?? Promise.resolve(); run.handle = null;
    // Schedule disposal after the caller has committed its synchronous state change.
    run.release = track(Promise.resolve().then(() => handle.dispose())); run.entry.cleanup = Promise.all([run.entry.cleanup, run.release]).then(noop);
    return run.release; };
  const cleanup = (run) => { release(run, run.handle); return run.entry.cleanup; };
  const retire = (run) => { run.invalid = true; const cleaned = cleanup(run); abort(run); return cleaned; };
  const beginRun = (entry, identity, blocked = false) => { const run = makeRun(entry, identity); run.blocked = blocked; entry.current = run; return run; };
  const waitForReopen = async (run, cleaned) => {
    let waiting = cleaned; for (;;) {
      await waiting; if (!current(run)) return false;
      // A retired acquisition can arrive while an earlier cleanup is still running.
      if (waiting !== run.entry.cleanup) { waiting = run.entry.cleanup; continue; }
      run.blocked = false; start(run); return current(run); } };
  const visibility = () => { for (const entry of [...entries.values()]) { const run = entry.current; if (current(run) && run.handle) call(run.handle, 'setVisible', state.getSnapshot().activeId === entry.id); } };
  const fail = (run, reason) => {
    if (!current(run)) return false; const code = safeCode(reason); if (!current(run)) return false;
    retire(run); return state.setPhase(run.entry.id, run.identity, 'error', code); };
  const acquire = (run, handle) => {
    if (!current(run)) return release(run, handle); let valid = false; try { valid = !!handle && typeof handle.dispose === 'function'; } catch {}
    if (!valid) { fail(run, 'TAB_INVALID_HANDLE'); return release(run, handle); }
    // A getter on a foreign handle can invoke application code, so check again.
    if (!current(run)) return release(run, handle); run.handle = handle; call(handle, 'setVisible', state.getSnapshot().activeId === run.entry.id); };
  const start = (run) => {
    if (!current(run) || run.started || run.blocked || run.entry.container == null) return; run.started = true;
    // Track acquisition before invoking provider code: onReady/onError can run synchronously.
    let done; track(new Promise((resolve) => { done = resolve; })); const reject = (reason) => { fail(run, reason); }; try {
      const result = run.entry.registration.provider.open(run.entry.spec, {
        container: run.entry.container, signal: run.abort.signal, onReady: () => current(run) && state.setPhase(run.entry.id, run.identity, 'ready'),
        onExit: () => {
          if (!current(run) || run.exitNotified) return false; run.exitNotified = true;
          try { Promise.resolve(lifecycle.onExit?.(run.entry.id, run.identity)).catch(noop); } catch { /* Exit cleanup remains provider-owned. */ }
          return true; },
        onError: (reason) => fail(run, reason), });
      if (result != null && typeof result.then === 'function') Promise.resolve(result).then((handle) => acquire(run, handle), reject).then(done, (reason) => { reject(reason); done(); });
      else Promise.resolve(acquire(run, result)).then(done, done);
    } catch (reason) { reject(reason); done(); } };

  // Ordinary close/retry/revocation await acquired resources, not unresolved opens.
  // dispose() additionally drains every already-started acquisition and its late cleanup.
  const close = (id) => {
    const tab = find(id); if (disposed || closing.has(id) || !tab?.closable) return Promise.resolve(false); closing.add(id); pendingMounts.delete(id);
    const entry = entries.get(id); if (entry) entries.delete(id); const cleaned = entry ? retire(entry.current) : Promise.resolve();
    const closed = state.close(id); if (pendingMounts.get(id)?.identity === tab.identity) pendingMounts.delete(id); closing.delete(id); visibility();
    return cleaned.then(() => closed); };
  const revoke = (registration, kind) => {
    if (registration.revoked) return registration.revoked; let done; registration.revoked = new Promise((resolve) => { done = resolve; });
    registration.active = false; if (providers.get(kind) === registration) providers.delete(kind);
    const owned = [...entries.values()].filter((entry) => entry.registration === registration);
    const waiting = [...pendingMounts.values()].filter((mount) => mount.registration === registration);
    for (const entry of owned) entry.current.invalid = true;
    Promise.all([...new Set([...owned, ...waiting].map((item) => item.id))].map(close)).then(done, done); return registration.revoked; };
  return Object.freeze({
    getSnapshot: state.getSnapshot, subscribe: state.subscribe, registerProvider(kind, provider) {
      if (disposed) throw error('TAB_CONTROLLER_DISPOSED'); if (!kinds.includes(kind)) throw new TypeError('Unsupported tab kind');
      if (!provider || typeof provider.open !== 'function') throw new TypeError('Provider must implement open');
      if (providers.has(kind)) throw error('TAB_PROVIDER_REGISTERED');
      const registration = { provider, active: true, revoked: null }; providers.set(kind, registration); return () => revoke(registration, kind); },
    open(spec) {
      if (disposed) return null; const snapshot = state.getSnapshot(), local = snapshot.tabs.find((tab) => !tab.closable);
      const existing = spec?.kind === 'profile-ui' && local?.profileId !== undefined && spec.profileId === local.profileId
        ? local : snapshot.tabs.find((tab) => tab.kind === spec?.kind && tab.key === spec?.key);
      const registration = providers.get(spec?.kind);
      if (!existing && !registration && spec?.kind !== 'launcher') throw error('TAB_PROVIDER_UNAVAILABLE'); const ticket = state.reserve(spec);
      if (!ticket) return null;
      // A launcher renders itself and starts no Host, so it needs no provider registration.
      const dropTicket = () => {
        if (pendingMounts.get(ticket.id)?.identity === ticket.identity) pendingMounts.delete(ticket.id);
        if (state.isCurrent(ticket.id, ticket.identity)) close(ticket.id); return null; };
      if (ticket.created && !ticket.local && registration) {
        // reserve publishes before the private entry exists; effects can mount or cancel here.
        if (disposed || !state.isCurrent(ticket.id, ticket.identity) || !registration.active || providers.get(spec.kind) !== registration) return dropTicket();
        const entry = newEntry(ticket.id, spec, registration); beginRun(entry, ticket.identity); entries.set(entry.id, entry);
        const waiting = pendingMounts.get(entry.id); pendingMounts.delete(entry.id);
        if (waiting?.identity === ticket.identity) { waiting.entry = entry; entry.container = waiting.container; start(entry.current); }
      } else if (ticket.created && !ticket.local && (disposed || !state.isCurrent(ticket.id, ticket.identity))) return dropTicket();
      visibility(); return ticket.id; },
    mount(id, container) {
      const tab = find(id); if (disposed || !tab?.closable || container == null) return () => Promise.resolve(false);
      const entry = entries.get(id), registration = entry?.registration || providers.get(tab.kind);
      // A launcher without a provider still exposes its container to an in-place replacement.
      if (!registration?.active && tab.kind !== 'launcher') return () => Promise.resolve(false);
      // During retry publication the state identity is newer than entry.current.
      const identity = tab.identity; let attachment = { id, identity, container, entry, registration };
      if (entry) { entry.container = container; start(entry.current); }
      else { const waiting = pendingMounts.get(id); if (waiting?.identity === identity && waiting.container === container) attachment = waiting; else pendingMounts.set(id, attachment); }
      let detached; return () => {
        if (!detached) {
          const bound = attachment.entry;
          const mounted = bound ? entries.get(id) === bound && bound.container === container : pendingMounts.get(id) === attachment;
          detached = mounted && state.isCurrent(id, identity) ? close(id) : Promise.resolve(false); }
        return detached; }; },
    activate(id, { focus = false } = {}) {
      if (disposed || !state.activate(id)) return false; visibility(); const run = activeRun(id);
      if (focus && state.getSnapshot().activeId === id && run) call(run.handle, 'focus'); return true; },
    close, suspend(id, code = 'TAB_PROVIDER_UNAVAILABLE') {
      const run = entries.get(id)?.current; if (!run || !find(id)?.closable) return Promise.resolve(false);
      // Keep the record/spec for retry, but invalidate callbacks and release its Guest.
      if (run.invalid) state.setPhase(id, run.identity, 'error', safeCode(code)); else fail(run, code); return cleanup(run).then(() => true); },
    retry(id) {
      const entry = entries.get(id), tab = find(id);
      if (disposed || !entry || !entry.registration.active || !tab?.closable || tab.kind !== entry.kind) return Promise.resolve(false);
      const previous = entry.current; previous.invalid = true; const cleaned = cleanup(previous), identity = state.retry(id); abort(previous);
      if (identity == null || disposed || entries.get(id) !== entry || !state.isCurrent(id, identity)) return cleaned.then(() => false);
      return waitForReopen(beginRun(entry, identity, true), cleaned); },
    // In-place conversion of the current launcher record. The tab keeps its ID, position,
    // and active state; everything else (identity, kind, title, private spec, run) is new.
    replace(id, spec) {
      const tab = find(id); if (disposed || !tab || !tab.closable || tab.kind !== 'launcher') return Promise.resolve(false);
      const registration = providers.get(spec?.kind); if (!registration?.active) return Promise.resolve(false);
      const entry = entries.get(id), previous = entry?.current || null, ticket = state.replace(id, spec); if (!ticket) return Promise.resolve(false);
      const identity = ticket.identity;
      const bail = () => { if (previous) retire(previous); if (pendingMounts.get(id)?.identity === identity) pendingMounts.delete(id); return false; };
      if (disposed || !state.isCurrent(id, identity) || entries.get(id) !== entry) return Promise.resolve(bail());
      if (!registration.active || providers.get(spec.kind) !== registration) {
        // The target provider was revoked during publication; mirror unregister and close.
        return close(id).then(() => { if (previous) retire(previous); return false; }); }
      const cleaned = previous ? retire(previous) : Promise.resolve(), waiting = pendingMounts.get(id); pendingMounts.delete(id);
      const container = entry?.container ?? waiting?.container ?? null, target = entry || newEntry(id, spec, registration);
      Object.assign(target, { kind: spec.kind, spec, registration, container }); entries.set(id, target); if (waiting) waiting.entry = target;
      return waitForReopen(beginRun(target, identity, true), cleaned); },
    // Reordering only permutes the published array; records, runs, and selection stay put.
    move(id, targetIndex) { return !disposed && state.move(id, targetIndex); },
    resize(id) { const run = activeRun(id); return !!run && call(run.handle, 'resize'); },
    // One Host-scoped command on the mounted view. The provider handle owns the
    // transport; this only proves the same run is still installed, so a caller
    // that outlived a retry or a close cannot reach the replacement Guest.
    async invoke(id, method, ...args) {
      const run = activeRun(id); if (!run) throw error('TAB_NOT_READY');
      let target; try { target = typeof method === 'string' ? run.handle[method] : undefined; } catch { target = undefined; }
      if (typeof target !== 'function') throw error('TAB_UNSUPPORTED'); const value = await target.call(run.handle, ...args);
      if (!current(run)) throw error('TAB_NOT_READY'); return value; },
    dispose() {
      if (disposal) return disposal; let done; disposal = new Promise((resolve) => { done = resolve; });
      disposed = true; const owned = [...entries.values()];
      // Invalidate every run before invoking any cancellation or cleanup code.
      for (const entry of owned) entry.current.invalid = true; entries.clear(); pendingMounts.clear();
      for (const registration of providers.values()) registration.active = false; providers.clear();
      for (const entry of owned) { abort(entry.current); cleanup(entry.current); }
      try { state.dispose(); } catch { /* Resource cleanup is independent of state observers. */ }
      (async () => { while (pending.size) await Promise.all([...pending]); })().then(done, done); return disposal; }, }); }
