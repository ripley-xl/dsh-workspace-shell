// Entry-level text edits for a profile's `cordis.patch.yml`. The file is a
// top-level YAML sequence of maps; each entry starts with a column-0 `- id:`
// line. Editing the text instead of re-serializing keeps the header comment,
// key order and untouched entries byte-identical, and avoids a YAML dependency
// in the plugin.
const ENTRY_START = /^- id:[ \t]+([^\s#]+)[ \t]*$/u, SIBLING = /^ {2}[A-Za-z_][A-Za-z0-9_-]*:/u;
const CONFIG_START = /^ {2}config:/u, NAME = /^ {2}name:/u;
const linesOf = (text) => String(text).split('\n');
const entryOf = (parsed, id) => parsed.entries.find((item) => item.id === id);
const entryLines = (entry) => entry && Array.isArray(entry.lines) ? entry.lines : null;
/** Splits a patch document into its header and addressable entries. */
export function parsePatch(text) {
  const header = [], entries = [];
  let current = null;
  for (const line of linesOf(text)) {
    const match = ENTRY_START.exec(line);
    if (match) entries.push(current = { id: match[1], lines: [line] });
    else (current ? current.lines : header).push(line);
  }
  return { header, entries };
}
/** The `config` section lines, including its `  config:` line; `null` when absent. */
export function entryConfigLines(entry) {
  const lines = entryLines(entry); if (!lines) return null;
  const start = lines.findIndex((line) => CONFIG_START.test(line)); if (start < 0) return null;
  let end = start + 1; while (end < lines.length && !SIBLING.test(lines[end])) end += 1;
  while (end > start + 1 && lines[end - 1].trim() === '') end -= 1;
  return lines.slice(start, end);
}
/** The entry's `name` value with surrounding quotes removed, or `null`. */
export function entryName(entry) {
  const lines = entryLines(entry); if (!lines) return null;
  const line = lines.find((item) => NAME.test(item)); if (!line) return null;
  const raw = line.slice(line.indexOf(':') + 1).trim();
  return raw ? (/^(['"]).*\1$/u.test(raw) ? raw.slice(1, -1) : raw) : null;
}
/**
 * Normalized config body for equality checks. The `  config:` line is dropped
 * and trailing whitespace is removed, so a re-copied section compares equal.
 */
export function configSignature(entry) {
  const lines = entryConfigLines(entry);
  return lines ? lines.slice(1).map((line) => line.replace(/[ \t]+$/u, '')).join('\n') : null;
}
const trailingBlanks = (lines) => { let count = 0; while (count < lines.length && lines[lines.length - 1 - count].trim() === '') count += 1; return count; };
/**
 * Replaces one entry's `config` section with `configLines` (which must start
 * with the `  config:` line). Returns the new document, or `null` when the
 * entry is absent. Other keys and every other entry stay untouched.
 */
export function replaceEntryConfig(text, id, configLines) {
  if (!Array.isArray(configLines) || configLines.length === 0) throw new TypeError('configLines must be a non-empty array');
  const parsed = parsePatch(text), entry = entryOf(parsed, id); if (!entry) return null;
  const existing = entryConfigLines(entry), at = existing ? entry.lines.indexOf(existing[0]) : entry.lines.length - trailingBlanks(entry.lines);
  entry.lines.splice(at, existing?.length ?? 0, ...configLines);
  return [...parsed.header, ...parsed.entries.flatMap((item) => item.lines)].join('\n');
}
/** Appends a new entry built from `id`, `name` and the desktop config section. */
export function appendConfigEntry(text, { id, name, configLines }) {
  if (typeof id !== 'string' || !id) throw new TypeError('id is required');
  if (typeof name !== 'string' || !name) throw new TypeError('name is required');
  if (!Array.isArray(configLines) || configLines.length === 0) throw new TypeError('configLines must be a non-empty array');
  const lines = linesOf(text); while (lines.at(-1) === '') lines.pop();
  lines.push(`- id: ${id}`, `  name: ${JSON.stringify(name)}`, ...configLines, '');
  return lines.join('\n');
}
/** `true` when the document already has an entry with this id. */
export function hasEntry(text, id) {
  return entryOf(parsePatch(text), id) !== undefined;
}
