// Remembered tab order: bounded identity tokens only, never titles, URLs, tokens,
// working directories, or session content.
//
// The Host validator in src/host/workspace-preferences-store.js uses the same
// limits; keep both copies in sync. This module stays import-free because the
// Shell build concatenates it with the rest of the Client.
const DEFAULT_LIMIT = 64, DEFAULT_TOKEN_LENGTH = 160, TOKEN = /^[A-Za-z0-9:._-]{1,160}$/u;
const bounded = (value, max, fallback) => Number.isInteger(value) && value > 0 && value <= max ? value : fallback;
const sameOrder = (left, right) => left.length === right.length && left.every((item, index) => item === right[index]);

// Accept both the bare array and the Host envelope, then drop invalid or repeated
// tokens. A corrupted preference degrades to "append", never to an error.
function normalized(value, limit, tokenLength) {
  const source = Array.isArray(value) ? value : value && typeof value === 'object' && Array.isArray(value.order) ? value.order : null;
  if (!source) return []; return source.filter((item) => typeof item === 'string' && item.length <= tokenLength && TOKEN.test(item))
    .filter((item, index, list) => list.indexOf(item) === index).slice(0, limit); }

export function createTabOrderMemory(options = {}) {
  const input = options && typeof options === 'object' ? options : {};
  const limit = bounded(input.limit, 512, DEFAULT_LIMIT), tokenLength = bounded(input.maxToken, 1024, DEFAULT_TOKEN_LENGTH);
  let order = Object.freeze([]), disposed = false;

  const valid = (identity) => typeof identity === 'string' && identity.length <= tokenLength && TOKEN.test(identity); const apply = (next) => {
    if (sameOrder(order, next)) return false; order = Object.freeze(next); return true; };

  return Object.freeze({
    // Load a persisted order. The newest snapshot replaces the previous one.
    hydrate(value) { return !disposed && apply(normalized(value, limit, tokenLength)); },
    rankOf(identity) { return disposed || !valid(identity) ? -1 : order.indexOf(identity); },
    // Index the tab should occupy among `slots`, which are the identities of the
    // tabs already on screen in display order (null for unremembered tabs).
    insertionIndex(identity, slots) {
      const list = Array.isArray(slots) ? slots : []; const rank = disposed || !valid(identity) ? -1 : order.indexOf(identity);
      if (rank < 0) return list.length; let index = 0;
      // Multiple tabs of one family stay adjacent, in arrival order.
      for (const [position, slot] of list.entries()) {
        const other = slot === identity ? rank : valid(slot) ? order.indexOf(slot) : -1; if (other >= 0 && other <= rank) index = position + 1; }
      return index; },
    // Fold the displayed identities into the remembered order. Closed identities keep
    // their slots so reopening a tab returns it to the familiar place; new identities
    // append. Overflow evicts closed identities from the left first.
    sync(slots) {
      if (disposed) return false; const open = [...new Set((Array.isArray(slots) ? slots : []).filter(valid))], present = new Set(open);
      const next = order.map((identity) => present.has(identity) ? open.shift() : identity); next.push(...open);
      while (next.length > limit) next.splice(Math.max(0, next.findIndex((identity) => !present.has(identity))), 1); return apply(next); },
    snapshot: () => order, dispose: () => { disposed = true; order = Object.freeze([]); }, }); }
