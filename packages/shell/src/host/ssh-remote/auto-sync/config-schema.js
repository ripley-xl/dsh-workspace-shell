// Schema-driven projection of DSH plugin Config values.
//
// DSH declares plugin configuration as a schemastery schema attached to the
// plugin's Config export (and exposes a serialized form through settings).
// This module understands that serialized schema: field roles (secret /
// credential-ref) and field shapes decide what may travel to another Host.
// It never classifies fields by their names.

import { getLogger } from '../../logging.js';

const log = getLogger('ssh-remote.auto-sync.config-schema');

const ABS_PATH = /^(?:~?\/|\/Users\/|\/home\/|\/Applications\/|\/private\/|\/tmp\/|\/var\/|\/opt\/|[A-Za-z]:[\\/]|\\\\)/u;
const SCHEME_LOCAL = /^(?:file|link):/iu;
const INLINE_LOCAL = /(?:^|[\s"'=])(?:file|link):/u;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function toPlainSchema(raw) {
  if (!raw) return null;
  let value = raw;
  if (typeof value === 'function' && typeof value.toJSON === 'function') value = value.toJSON();
  else if (typeof value === 'object' && typeof value.toJSON === 'function') value = value.toJSON();
  else if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return null; }
  }
  return isPlainObject(value) ? value : null;
}

function nodeAt(schema, ref) {
  if (ref === undefined || ref === null) return null;
  if (typeof ref === 'object') {
    if (isPlainObject(ref.refs) && ref.uid !== undefined) return ref.refs[String(ref.uid)] ?? null;
    return isPlainObject(ref) ? ref : null;
  }
  if (isPlainObject(schema?.refs)) return schema.refs[String(ref)] ?? null;
  return null;
}

function rootOf(schema) {
  if (!isPlainObject(schema)) return null;
  if (isPlainObject(schema.refs) && schema.uid !== undefined) return nodeAt(schema, schema.uid);
  return schema;
}

/** Serialize one runtime Config schema or descriptor into plain JSON. */
export function plainConfigSchema(raw) {
  return toPlainSchema(raw);
}

/**
 * Read all available plugin Config schemas keyed by profile entry id.
 * Runtime Config from Loader entries is preferred; settings.describe() fills
 * entries whose runtime schema is unavailable (for example volatile-only).
 */
export function collectConfigSchemas({ configEditor = null, settings = null } = {}) {
  const schemas = {};
  const editor = typeof configEditor === 'function' ? configEditor() : configEditor;
  if (typeof editor?.entries === 'function') {
    try {
      for (const entry of editor.entries()) {
        const id = entry?.options?.id;
        if (typeof id !== 'string') continue;
        const raw = entry?.fiber?.runtime?.Config ?? entry?.fiber?.runtime?.schema ?? entry?.schema;
        const schema = toPlainSchema(raw);
        if (schema) schemas[id] = schema;
      }
    } catch (error) {
      log.debug('could not read Config schemas from config editor entries', {
        event: 'config-schema.editor.failed', error,
      });
    }
  }
  if (typeof settings?.describe === 'function') {
    try {
      for (const descriptor of settings.describe()) {
        if (typeof descriptor?.ns !== 'string' || schemas[descriptor.ns]) continue;
        const schema = toPlainSchema(descriptor.schema);
        if (schema) schemas[descriptor.ns] = schema;
      }
    } catch (error) {
      log.debug('could not read Config schemas from settings descriptors', {
        event: 'config-schema.settings.failed', error,
      });
    }
  }
  return schemas;
}

function isMachineScalar(value) {
  if (typeof value !== 'string') return false;
  const text = value.trim();
  return Boolean(text) && (ABS_PATH.test(text) || SCHEME_LOCAL.test(text) || INLINE_LOCAL.test(text));
}

function matchesType(node, value) {
  if (!node || typeof node !== 'object') return false;
  switch (node.type) {
    case 'object': return isPlainObject(value);
    case 'dict': return isPlainObject(value);
    case 'array': return Array.isArray(value);
    case 'string': return typeof value === 'string';
    case 'number': return typeof value === 'number';
    case 'boolean': return typeof value === 'boolean';
    case 'const': return value === node.value;
    default: return true;
  }
}

function projectNode(local, remote, node, schema, path, exclusions) {
  const at = (childPath) => (path ? `${path}.${childPath}` : childPath);
  if (!isPlainObject(node)) return { exclude: 'unsupported-config-field' };
  const role = typeof node.meta?.role === 'string' ? node.meta.role : null;
  if (role === 'secret') return { exclude: 'secret-or-credential' };
  if (role === 'credential-ref') return { value: structuredClone(local) };
  if (role === 'machine-local' || role === 'machine-specific') return { exclude: 'machine-specific' };
  if (isMachineScalar(local)) return { exclude: 'machine-specific' };

  switch (node.type) {
    case 'object': {
      if (!isPlainObject(local)) return { value: structuredClone(local) };
      const dict = isPlainObject(node.dict) ? node.dict : {};
      const remoteObject = isPlainObject(remote) ? remote : {};
      const result = {};
      for (const [key, ref] of Object.entries(dict)) {
        const fieldPath = at(key);
        if (Object.hasOwn(local, key)) {
          const projected = projectNode(local[key], remoteObject[key], nodeAt(schema, ref), schema, fieldPath, exclusions);
          if (projected.exclude) {
            exclusions.push({ path: fieldPath, reason: projected.exclude });
            if (Object.hasOwn(remoteObject, key)) result[key] = structuredClone(remoteObject[key]);
          } else {
            result[key] = projected.value;
          }
        } else if (Object.hasOwn(remoteObject, key)) {
          // Local Config no longer declares this schema field: strict mirror removes it.
          // Excluded fields are only preserved when the local Config still has
          // them and projection explicitly excludes the local value.
        }
      }
      for (const key of Object.keys(local)) {
        if (Object.hasOwn(dict, key)) continue;
        exclusions.push({ path: at(key), reason: 'unsupported-config-field' });
        if (Object.hasOwn(remoteObject, key)) result[key] = structuredClone(remoteObject[key]);
      }
      // Remote-only fields that the schema does not declare are outside the
      // managed Config contract and stay untouched.
      for (const key of Object.keys(remoteObject)) {
        if (Object.hasOwn(dict, key) || Object.hasOwn(local, key)) continue;
        result[key] = structuredClone(remoteObject[key]);
      }
      return { value: result };
    }
    case 'dict': {
      if (!isPlainObject(local)) return { value: structuredClone(local) };
      const inner = nodeAt(schema, node.inner);
      const remoteObject = isPlainObject(remote) ? remote : {};
      const result = {};
      for (const key of Object.keys(local)) {
        const fieldPath = at(key);
        const projected = projectNode(local[key], remoteObject[key], inner, schema, fieldPath, exclusions);
        if (projected.exclude) {
          exclusions.push({ path: fieldPath, reason: projected.exclude });
          if (Object.hasOwn(remoteObject, key)) result[key] = structuredClone(remoteObject[key]);
        } else {
          result[key] = projected.value;
        }
      }
      return { value: result };
    }
    case 'array': {
      if (!Array.isArray(local)) return { value: structuredClone(local) };
      const inner = nodeAt(schema, node.inner);
      const remoteArray = Array.isArray(remote) ? remote : [];
      const result = [];
      for (let index = 0; index < local.length; index += 1) {
        const fieldPath = path ? `${path}[${index}]` : `[${index}]`;
        const projected = projectNode(local[index], remoteArray[index], inner, schema, fieldPath, exclusions);
        if (projected.exclude) {
          exclusions.push({ path: fieldPath, reason: projected.exclude });
          if (index < remoteArray.length) result.push(structuredClone(remoteArray[index]));
        } else {
          result.push(projected.value);
        }
      }
      return { value: result };
    }
    case 'tuple': {
      if (!Array.isArray(local)) return { value: structuredClone(local) };
      const items = Array.isArray(node.list) ? node.list : [];
      const remoteArray = Array.isArray(remote) ? remote : [];
      const result = [];
      for (let index = 0; index < local.length; index += 1) {
        const fieldPath = `${path}[${index}]`;
        const child = nodeAt(schema, items[index] ?? node.inner);
        const projected = projectNode(local[index], remoteArray[index], child, schema, fieldPath, exclusions);
        if (projected.exclude) {
          exclusions.push({ path: fieldPath, reason: projected.exclude });
          if (index < remoteArray.length) result.push(structuredClone(remoteArray[index]));
        } else {
          result.push(projected.value);
        }
      }
      return { value: result };
    }
    case 'union': {
      const candidates = (Array.isArray(node.list) ? node.list : []).map((ref) => nodeAt(schema, ref)).filter(Boolean);
      const chosen = candidates.find((candidate) => matchesType(candidate, local));
      if (chosen) return projectNode(local, remote, chosen, schema, path, exclusions);
      return { value: structuredClone(local) };
    }
    case 'intersect': {
      if (!isPlainObject(local)) return { value: structuredClone(local) };
      const branches = (Array.isArray(node.list) ? node.list : []).map((ref) => nodeAt(schema, ref)).filter((child) => child?.type === 'object');
      if (branches.length === 0) return { value: structuredClone(local) };
      const dict = {};
      for (const branch of branches) Object.assign(dict, branch.dict ?? {});
      return projectNode(local, remote, { ...node, type: 'object', dict }, schema, path, exclusions);
    }
    default:
      // Primitive / const / any / never leaves follow their declared value.
      return { value: structuredClone(local) };
  }
}

/**
 * Project one plugin Config value according to its DSH schemastery schema.
 * @returns {{supported: boolean, value?: unknown, exclusions: {path:string,reason:string}[]}}
 */
export function projectConfigWithSchema(local, remote, schema) {
  const normalized = toPlainSchema(schema);
  const root = rootOf(normalized);
  if (!root || typeof root.type !== 'string') {
    return { supported: false, exclusions: [{ path: '', reason: 'unsupported-config-schema' }] };
  }
  const exclusions = [];
  const projected = projectNode(local, remote, root, normalized, '', exclusions);
  if (projected.exclude) {
    exclusions.push({ path: '', reason: projected.exclude });
    return { supported: true, value: structuredClone(remote), exclusions };
  }
  return { supported: true, value: projected.value, exclusions };
}
