// Per-profile tab display preferences: a stable workspace identity maps to a
// custom label and one palette color. Import-free because the Shell build
// concatenates this module into the generated Client.
//
// The Host validator in src/host/workspace-preferences-store.js imports the
// same palette and limits, so persisted records and the editor cannot drift.
//
// Nothing here knows about host records, URLs, working directories, or session
// content: an appearance is identity, an optional name, and an optional color.
export const TAB_APPEARANCE_COLORS = Object.freeze(['blue', 'green', 'amber', 'red', 'gray']);
export const TAB_APPEARANCE_LIMIT = 64;
export const TAB_APPEARANCE_NAME_MAX = 64;

const TOKEN = /^[A-Za-z0-9:._-]{1,160}$/u, TOKEN_LENGTH = 160; const COLOR_IDS = new Set(TAB_APPEARANCE_COLORS), EMPTY = Object.freeze([]);
const validIdentity = (identity) => typeof identity === 'string' && identity.length <= TOKEN_LENGTH && TOKEN.test(identity);

function normalizeName(value) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new TypeError('Tab appearance name must be a string'); const name = value.trim(); if (!name) return undefined;
  if (name.length > TAB_APPEARANCE_NAME_MAX || /[\0\r\n]/u.test(name)) throw new TypeError(`Tab appearance name must be a single line of at most ${TAB_APPEARANCE_NAME_MAX} characters`);
  return name; }

function normalizeColor(value) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || !COLOR_IDS.has(value)) throw new TypeError('Unsupported tab appearance color'); return value; }

// Internal map values omit the identity; entries() re-adds it for the wire.
function entryOf(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Tab appearance entry must be an object');
  const name = normalizeName(value.name), color = normalizeColor(value.color); if (name === undefined && color === undefined) return null;
  return Object.freeze({ ...(name === undefined ? {} : { name }), ...(color === undefined ? {} : { color }) }); }
const sameEntry = (left, right) => !left || !right ? left === right : left.name === right.name && left.color === right.color;
const listOf = (entries) => Object.freeze(entries.map(([id, value]) => Object.freeze({ id, ...value })));

// Tolerant read path: malformed records are skipped instead of failing the
// whole preference. Unknown fields are not copied into the result.
function normalizedEntries(value, limit = TAB_APPEARANCE_LIMIT) {
  const source = Array.isArray(value) ? value : value && typeof value === 'object' && Array.isArray(value.entries) ? value.entries : null;
  if (!source) return []; const records = new Map(); for (const item of source) {
    if (records.size >= limit) break; if (!item || typeof item !== 'object' || Array.isArray(item) || !validIdentity(item.id)) continue;
    try { const entry = entryOf(item); if (entry) records.set(item.id, entry); } catch {} }
  return [...records]; }

export function createTabAppearanceMemory(options = {}) {
  const input = options && typeof options === 'object' ? options : {};
  const limit = Number.isInteger(input.limit) && input.limit > 0 && input.limit <= 512 ? Math.min(input.limit, TAB_APPEARANCE_LIMIT) : TAB_APPEARANCE_LIMIT;
  let records = new Map(), snapshot = EMPTY, disposed = false;
  const apply = (next) => { records = next; snapshot = listOf([...records]); return true; };
  const sameRecords = (next) => next.size === records.size && [...next].every(([id, entry]) => sameEntry(records.get(id), entry));
  return Object.freeze({
    colors: TAB_APPEARANCE_COLORS, limit,
    // Load persisted entries. Invalid items are dropped and a malformed
    // envelope reads as empty; this never throws on stored data.
    hydrate(value) {
      if (disposed) return false; const next = new Map(normalizedEntries(value, limit)); return sameRecords(next) ? false : apply(next); },
    get: (identity) => disposed || !validIdentity(identity) ? null : records.get(identity) ?? null,
    // Compute the next persisted list without mutating the live memory. The
    // caller writes this list first and commits only after the Host saved it.
    prepare(identity, value) {
      const unchanged = () => Object.freeze({ changed: false, entries: snapshot }); if (disposed || !validIdentity(identity)) return unchanged();
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Tab appearance must be an object');
      const entry = entryOf(value); if (sameEntry(records.get(identity) ?? null, entry)) return unchanged(); const next = new Map(records);
      // Re-insert so the least recently edited identity is evicted first.
      next.delete(identity); if (entry) next.set(identity, entry); while (next.size > limit) next.delete(next.keys().next().value);
      return Object.freeze({ changed: true, entries: listOf([...next]) }); },
    entries: () => snapshot, dispose() { if (!disposed) { disposed = true; records = new Map(); snapshot = EMPTY; } }, }); }
