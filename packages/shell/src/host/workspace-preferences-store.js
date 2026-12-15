// Host-side workspace tab preferences: one bounded order list and one bounded
// display-appearance list per DSH profile.
//
// The store opens its storage domain lazily, so a profile without the storage
// backend (or with a backend that fails to open) keeps the Shell usable: reads
// return empty values, appearance reports `available: false`, and writes report
// `false`. Limits are shared with the Client modules where practical.
//
// The domain schema is deliberately permissive. The storage layer validates
// every stored record while opening the domain, so a strict schema would make
// one damaged preference poison the domain until a restart. This store
// validates at its own read boundary instead, which lets the next write
// replace the damaged record.
import { TAB_APPEARANCE_COLORS, TAB_APPEARANCE_LIMIT, TAB_APPEARANCE_NAME_MAX } from '../tab-appearance.js';

const DOMAIN = Object.freeze({
  name: 'workspace_shell', version: 1, layout: 'per-record',
  tables: { tab_order: { valueSchema: { parse: (value) => value } }, tab_appearance: { valueSchema: { parse: (value) => value } } },
});
const RECORD_KEY = 'default', ORDER_LIMIT = 64, TOKEN_LENGTH = 160;
const TOKEN = /^[A-Za-z0-9:._-]{1,160}$/u;
const COLOR_IDS = new Set(TAB_APPEARANCE_COLORS), EMPTY = Object.freeze([]);
const record = (value, message) => { if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(message); return value; };
const validIdentity = (id) => typeof id === 'string' && id.length <= TOKEN_LENGTH && TOKEN.test(id);
const checked = (value, label, listLabel, limit, key) => {
  record(value, `${label} must be an object`);
  if (value.version !== 1) throw new TypeError(`Unsupported ${label.toLowerCase()} version`);
  if (!Array.isArray(value[key])) throw new TypeError(`${listLabel} must be an array`);
  if (value[key].length > limit) throw new TypeError(`${label} is too long`);
};
// Persisted shape: { version: 1, order: string[] }. Unknown fields are dropped,
// repeated identities collapse, and anything malformed rejects the whole record.
export function validateTabOrder(value) {
  checked(value, 'Tab order', 'Tab order', ORDER_LIMIT, 'order');
  const order = [];
  for (const item of value.order) {
    if (!validIdentity(item)) throw new TypeError('Invalid tab identity');
    if (!order.includes(item)) order.push(item);
  }
  return Object.freeze({ version: 1, order: Object.freeze(order) });
}
function appearanceName(value) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new TypeError('Tab appearance name must be a string');
  const name = value.trim(); if (!name) return undefined;
  if (name.length > TAB_APPEARANCE_NAME_MAX || /[\0\r\n]/u.test(name)) throw new TypeError(`Tab appearance name must be a single line of at most ${TAB_APPEARANCE_NAME_MAX} characters`);
  return name;
}
function appearanceColor(value) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || !COLOR_IDS.has(value)) throw new TypeError('Unsupported tab appearance color');
  return value;
}
// Persisted shape:
// { version: 1, entries: [{ id, name?, color? }] }. The record stores display
// information only; no host alias, URL, working directory, or session content.
export function validateTabAppearance(value) {
  checked(value, 'Tab appearance', 'Tab appearance entries', TAB_APPEARANCE_LIMIT, 'entries');
  const records = new Map();
  for (const item of value.entries) {
    record(item, 'Tab appearance entry must be an object');
    if (!validIdentity(item.id)) throw new TypeError('Invalid tab identity');
    const name = appearanceName(item.name), color = appearanceColor(item.color);
    if (name === undefined && color === undefined) continue;
    // Re-insert so the client's least-recently edited entries sort the same way.
    records.delete(item.id);
    records.set(item.id, Object.freeze({ id: item.id, ...(name === undefined ? {} : { name }), ...(color === undefined ? {} : { color }) }));
  }
  return Object.freeze({ version: 1, entries: Object.freeze([...records.values()]) });
}
export function createWorkspacePreferencesStore({ getStorageDomain } = {}) {
  let opening = null, tables = null, domainHandle = null, domainOwned = false, unavailable = false, disposed = false;
  async function open() {
    if (disposed || unavailable) return null;
    if (tables) return tables;
    if (!opening) opening = Promise.resolve().then(async () => {
      try {
        const storage = typeof getStorageDomain === 'function' ? getStorageDomain() : null;
        if (!storage || typeof storage.open !== 'function') throw new Error('storage unavailable');
        const usable = (domain) => domain && typeof domain.table === 'function';
        let domain, owned = true;
        try { domain = await storage.open(DOMAIN); } catch (error) {
          // A hot-reloaded Shell can race the previous generation's unclosed
          // domain. Reuse that open handle instead of degrading appearance
          // and order until the whole Host restarts.
          if (typeof storage.get !== 'function') throw error;
          try { domain = storage.get(DOMAIN.name); } catch { domain = undefined; }
          if (!usable(domain)) throw error;
          owned = false;
        }
        if (!usable(domain)) throw new Error('storage unavailable');
        domainHandle = domain; domainOwned = owned;
        return (tables = Object.freeze({ order: domain.table('tab_order'), appearance: domain.table('tab_appearance') }));
      } catch { unavailable = true; return null; } finally { opening = null; }
    });
    return opening;
  }
  // The storage facility allows only one open handle per domain name. A plugin
  // reload must release this handle or the next Shell instance cannot read
  // order or appearance until the whole Host restarts.
  async function dispose() {
    if (disposed) return;
    disposed = true; unavailable = true;
    if (opening) { try { await opening; } catch { /* Opening already failed. */ } }
    const domain = domainHandle, owned = domainOwned;
    domainHandle = null; domainOwned = false; tables = null;
    // A shared handle belongs to an earlier generation; Host shutdown owns it.
    if (owned && domain && typeof domain.close === 'function') try { await domain.close(); } catch { /* Closing is best effort during unload. */ }
  }
  const read = async (key, field, validate, empty) => {
    const current = await open();
    if (!current) return empty;
    try { const value = current[key].get(RECORD_KEY); return value ? validate(value)[field] : empty; } catch { return empty; }
  };
  const write = async (key, value) => {
    const current = await open();
    if (!current) return false;
    try { await current[key].put(RECORD_KEY, value); return true; } catch { return false; }
  };
  const appearance = (entries, available) => Object.freeze({ entries, available });
  return Object.freeze({
    domain: DOMAIN,
    // Read the persisted order. Corrupt records and unavailable storage read as empty.
    readOrder: () => read('order', 'order', validateTabOrder, EMPTY),
    // Persist one order. Invalid input throws; storage failure reports false.
    writeOrder: async (order) => write('order', validateTabOrder({ version: 1, order })),
    // Appearance reports whether the storage backend opened. A malformed record
    // still reports available so the next save can replace it; an unreadable
    // backend reports unavailable so the Client does not overwrite unseen data.
    async readAppearance() {
      const current = await open(); if (!current) return appearance(EMPTY, false);
      let stored; try { stored = current.appearance.get(RECORD_KEY); } catch { return appearance(EMPTY, false); }
      try { return appearance(stored ? validateTabAppearance(stored).entries : EMPTY, true); } catch { return appearance(EMPTY, true); }
    },
    // Persist the complete appearance list. Invalid input throws; storage failure reports false.
    writeAppearance: async (entries) => write('appearance', validateTabAppearance({ version: 1, entries })),
    dispose,
  });
}
