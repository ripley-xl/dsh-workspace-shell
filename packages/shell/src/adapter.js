// Private, version-gated view adapter. Never disposes or redeclares host Slots.

export const frameSeats = Object.freeze({ sidebar: 'single', main: 'keyed', rightbar: 'single', 'shell.bottom': 'single', 'shell.overlay': 'list', 'shell.leading': 'single' });

export function matchesFrameEntry(entry) {
  return typeof entry?.component === 'function' && typeof entry.store?.create === 'function'
    && Object.entries(frameSeats).every(([key, kind]) => entry.children?.[key]?.kind === kind && entry.children[key].scope === 'root')
    && Object.getOwnPropertyDescriptor(entry, 'component')?.writable === true; }

export function installFrameAdapter(slots, makeView, validate = () => true) {
  const core = slots?._core, contested = new WeakMap(), listeners = new Set(); let stopped = false, enabled = true, binding, revision = 0;
  let snapshot = Object.freeze({ phase: 'waiting', revision });
  const refresh = (changes) => { snapshot = Object.freeze({ ...snapshot, ...changes, revision: ++revision }); for (const listener of [...listeners]) listener(); };
  const publish = (phase) => { if (snapshot.phase !== phase) refresh({ phase }); };
  const poke = () => { const record = core.records.get('root'); if (record?.spec) core.markDirty('root', record); }; const detach = () => {
    const current = binding; binding = undefined; if (!current) return null;
    // Retained wrappers become pass-through even when another plugin wrapped us.
    current.cell.active = false; if (current.entry.component === current.view) current.entry.component = current.original; return current; };
  const release = () => { const current = detach(); if (current && core.isLive(current.entry)) poke(); };
  const stop = (phase) => { release(); publish(phase); }, fail = () => { enabled = false; release(); publish('fallback'); };
  const compatible = [core?.records?.get, core?.markDirty, core?.isLive, slots?.subscribe, slots?.entries].every((value) => typeof value === 'function');
  const rootIs = (entry) => !slots.entriesOfSlot || slots.entriesOfSlot('root')[0] === entry; const reconcile = () => {
    if (stopped || !enabled || !compatible) return; const entries = slots.entries('root');
    if (entries.length !== 1) return stop(entries.length ? 'conflict' : 'waiting'); const entry = entries[0];
    if (!rootIs(entry)) return stop('unsupported'); if (binding?.entry === entry) {
      if (entry.component === binding.view) return; contested.set(entry, binding.original); return stop('conflict'); }
    release(); if (contested.has(entry)) { if (entry.component !== contested.get(entry)) return stop('conflict'); contested.delete(entry); }
    try { if (!matchesFrameEntry(entry) || !validate(entry)) return stop('unsupported'); } catch { return stop('unsupported'); }
    // An abdicated root must stay abdicated; do not bypass renderer error policy.
    if (!rootIs(entry)) return stop('unsupported');
    const original = entry.component, cell = { active: true }, abortCell = () => { cell.active = false; publish('unsupported'); }; let view;
    try { view = makeView(original, cell, () => { if (!stopped && cell.active && binding?.cell === cell) fail(); }); } catch {}
    if (typeof view !== 'function') return abortCell(); binding = { entry, original, view, cell };
    try { entry.component = view; poke(); publish('active'); } catch { stop('unsupported'); } };
  const unsubscribe = compatible ? slots.subscribe('root', reconcile) : () => {};
  try { if (compatible) reconcile(); else publish('unsupported'); } catch { unsubscribe(); detach(); stopped = true; publish('unsupported'); }
  return {
    reportFrame(frame) { if (!stopped) refresh({ frame: frame ? Object.freeze(frame) : null }); }, getSnapshot: () => snapshot,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    setEnabled(value) { if (stopped) return; enabled = Boolean(value); if (enabled) reconcile(); else { release(); publish('original'); } },
    dispose() { if (stopped) return; stopped = true; unsubscribe(); release(); publish('disposed'); listeners.clear(); }, }; }

// The right column's occupant is a DSH Slot entry. The slot core catches one
// render crash and "abdicates" that entry: it is removed from the cell for the
// rest of the page. The right Sidebar's own store still says `expanded`, so the
// conversation header's expand control (rendered only while collapsed) is gone
// and the panel cannot be reached again. A crashed entry can be revived by
// removing it from the core's abdication set and marking the cell dirty: a
// fresh error boundary then renders it again from the current state, which
// covers transient commit-phase failures (session view churn). The attempt
// budget is bounded so a deterministic crash cannot loop; after exhaustion the
// column is collapsed so the header control comes back.
export const RIGHTBAR_RECOVERY_SLOTS = Object.freeze(['rightbar', 'rightbar.session']);
export const RIGHTBAR_RECOVERY_DELAYS = Object.freeze([120, 400, 1200]);
const DEFAULT_TIMERS = Object.freeze({ setTimeout: (callback, delay) => setTimeout(callback, delay), clearTimeout: (handle) => clearTimeout(handle) });

export function installRightbarSlotRecovery(slots, options = {}) {
  const input = options && typeof options === 'object' ? options : {}, core = slots?._core, timers = input.timers ?? DEFAULT_TIMERS;
  const delays = Array.isArray(input.delays) && input.delays.length ? input.delays : RIGHTBAR_RECOVERY_DELAYS;
  const maxAttempts = Number.isInteger(input.maxAttempts) && input.maxAttempts > 0 ? input.maxAttempts : 3;
  const quietMs = Number.isFinite(input.quietMs) && input.quietMs >= 0 ? input.quietMs : 2000;
  const onFailure = typeof input.onFailure === 'function' ? input.onFailure : null, getService = typeof input.getService === 'function' ? input.getService : () => undefined;
  const supported = typeof slots?.subscribe === 'function' && typeof slots.entries === 'function' && typeof slots.entriesOfSlot === 'function'
    && core instanceof Object && typeof core.records?.get === 'function' && typeof core.markDirty === 'function' && core.abdicated instanceof WeakSet;
  if (!supported) return null; let stopped = false, attempts = 0, retryTimer = null, quietTimer = null, lastError = null, exhausted = false;
  const read = (method, key) => { try { const value = slots[method](key); return Array.isArray(value) ? value : []; } catch { return []; } };
  const raw = (key) => read('entries', key), active = (key) => read('entriesOfSlot', key);
  // A cell is broken when it still has registrations but none of them render,
  // and the core remembers abdicating at least one of them.
  const broken = () => RIGHTBAR_RECOVERY_SLOTS.map((key) => {
    const entries = raw(key), dead = entries.filter((entry) => core.abdicated.has(entry));
    return entries.length && !active(key).length && dead.length ? { key, entries: dead } : null;
  }).find(Boolean) ?? null; const clearQuiet = () => { if (quietTimer !== null) { timers.clearTimeout(quietTimer); quietTimer = null; } };
  const scheduleQuiet = () => {
    if (stopped || quietTimer !== null) return; quietTimer = timers.setTimeout(() => {
      quietTimer = null; if (stopped) return;
      // Only a column that stayed healthy earns a fresh attempt budget.
      if (broken() === null) { attempts = 0; exhausted = false; }
    }, quietMs); };
  const revive = (target) => {
    const record = core.records?.get?.(target.key); const changed = target.entries.filter((entry) => core.abdicated.delete(entry)).length > 0;
    if (changed && record !== undefined) core.markDirty(target.key, record); return changed; };
  // Collapse the expanded right column so the header's expand control (which
  // renders only on a collapsed layout) becomes reachable again.
  const releaseControl = () => {
    let sidebarRight; try { sidebarRight = getService('sidebarRight'); } catch { sidebarRight = null; }
    if (!sidebarRight || typeof sidebarRight.isExpanded !== 'function' || typeof sidebarRight.toggleExpanded !== 'function') return false;
    try { if (sidebarRight.isExpanded() !== true) return false; sidebarRight.toggleExpanded(); return true; } catch { return false; } };
  const fail = () => {
    if (exhausted) return; exhausted = true; releaseControl();
    try { onFailure?.(lastError); } catch { /* A diagnostic hook never breaks recovery. */ }
    // A later, unrelated crash may deserve its own attempts.
    retryTimer = timers.setTimeout(() => { retryTimer = null; attempts = 0; exhausted = false; }, 30000); };
  const examine = () => {
    if (stopped || retryTimer !== null) return; const target = broken(); if (target === null) { scheduleQuiet(); return; }
    clearQuiet(); if (attempts >= maxAttempts) { fail(); return; }
    const delay = delays[Math.min(attempts, delays.length - 1)]; attempts += 1; retryTimer = timers.setTimeout(() => {
      retryTimer = null; if (stopped) return; const next = broken(); if (next === null) { scheduleQuiet(); return; }
      // markDirty notifies this installer on its next microtask flush; a crash
      // during the retry lands here as a fresh, already-abdicated cell.
      revive(next);
    }, delay); };
  const unsubscribers = []; for (const key of RIGHTBAR_RECOVERY_SLOTS) {
    try { const off = slots.subscribe(key, examine); if (typeof off === 'function') unsubscribers.push(off); } catch { /* A slot without a live record still needs the other watcher. */ }
  }
  const unsubscribe = () => { for (const off of unsubscribers.splice(0)) off(); }; const offEntryError = typeof core.onEntryError === 'function'
    ? core.onEntryError((key, _entry, error) => { if (RIGHTBAR_RECOVERY_SLOTS.includes(key)) lastError = Object.freeze({ code: key, message: safeMessage(error) }); })
    : () => {};
  // Repair an already-broken column when this installer attaches (plugin reload
  // and frame re-attachment happen after a crash as well).
  examine(); return Object.freeze({
    getSnapshot: () => Object.freeze({ attempts, maxAttempts, exhausted, error: lastError }),
    reviveNow: () => { const target = broken(); return target === null ? false : revive(target); }, dispose() {
      if (stopped) return; stopped = true; try { unsubscribe?.(); } catch { /* Subscription teardown is best effort. */ }
      try { offEntryError?.(); } catch { /* Listener teardown is best effort. */ }
      clearQuiet(); if (retryTimer !== null) { timers.clearTimeout(retryTimer); retryTimer = null; } }, }); }
function safeMessage(error) {
  try { const message = typeof error === 'string' ? error : error?.message; return typeof message === 'string' && message.length <= 240 ? message : 'Right Sidebar slot crashed'; }
  catch { return 'Right Sidebar slot crashed'; } }
