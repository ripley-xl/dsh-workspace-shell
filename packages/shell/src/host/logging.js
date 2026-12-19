// Structured host logging for dsh-workspace-shell.
//
// Every host component logs through this module. Records are JSON Lines so a
// failure can be read together with the operations, responses and SSH activity
// that led to it. Files live next to the existing SSH Remote diagnostics:
//
//   manager.log         all enabled levels (debug by default)
//   manager-errors.log  errors only, for quick incident triage
//   auto-connect.log    legacy plain-text SSH transport trace
//
// Logging is synchronous and never throws: a failed log write must not change
// the operation it is describing. Values pass through the diagnostics
// sanitizers so tokens, private keys, authenticated URLs and secrets are
// redacted before they reach disk.

import {
  appendFileSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import { safeDetails, safeMessage } from './ssh-remote/diagnostics.js';

export const LOG_LEVELS = Object.freeze({ debug: 10, info: 20, warn: 30, error: 40, silent: 100 });
export const LOG_DEFAULT_LEVEL = 'debug';
export const LOG_MAX_BYTES = 4 * 1024 * 1024;
export const LOG_ERROR_MAX_BYTES = 2 * 1024 * 1024;
export const LOG_MAX_BACKUPS = 3;

const ERROR_KEYS = new Set(['name', 'message', 'stack', 'code', 'level', 'fatal', 'errno', 'syscall', 'details', 'cause', 'errors']);
const MAX_CAUSE_DEPTH = 5;
const MAX_AGGREGATE_ERRORS = 16;
const SENSITIVE_KEY = /^(?:token|tokens|access[_-]?token|refresh[_-]?token|id[_-]?token|auth[_-]?token|secret|secrets|password|passphrase|private[_-]?key|api[_-]?key|access[_-]?key|auth[_-]?key|cookie|set[_-]?cookie|authorization|credentials?|session[_-]?key|client[_-]?lease|browser[_-]?url|authenticated[_-]?url|auth[_-]?url)$/iu;

function normalizeLevel(value, fallback) {
  if (typeof value === 'string') {
    const level = value.trim().toLowerCase();
    if (Object.hasOwn(LOG_LEVELS, level)) return level;
  }
  return fallback;
}

function positiveInteger(value, fallback) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : fallback;
}

function nonNegativeInteger(value, fallback) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : fallback;
}

function redactSensitive(value, depth = 0) {
  if (value === null || typeof value !== 'object' || depth > 8) return value;
  if (Array.isArray(value)) return value.map((item) => redactSensitive(item, depth + 1));
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = SENSITIVE_KEY.test(key) ? '[redacted]' : redactSensitive(item, depth + 1);
  }
  return out;
}

/** Directory holding this plugin's host logs. */
export function defaultLogDirectory() {
  return process.env.DSH_WORKSPACE_SHELL_LOG_DIR
    || path.join(homedir(), '.dsh', 'ssh-remote', 'logs');
}

function defaultLogLevel() {
  const configured = process.env.DSH_WORKSPACE_SHELL_LOG_LEVEL;
  if (configured && Object.hasOwn(LOG_LEVELS, configured.trim().toLowerCase())) {
    return configured.trim().toLowerCase();
  }
  // Keep `node --test` from flooding the user's real diagnostics directory.
  // Tests that assert log files set DSH_WORKSPACE_SHELL_LOG_DIR explicitly.
  if (process.env.NODE_TEST_CONTEXT && !process.env.DSH_WORKSPACE_SHELL_LOG_DIR) return 'silent';
  return LOG_DEFAULT_LEVEL;
}

/**
 * Convert any thrown value into a sanitized, bounded object. Includes the
 * stack, own properties and the complete cause/aggregate chain.
 */
export function serializeError(value, { depth = 0, seen = new Set(), maxDepth = MAX_CAUSE_DEPTH } = {}) {
  if (value === null || value === undefined) return { message: String(value) };
  if (typeof value !== 'object') return { message: safeMessage(value) };
  if (seen.has(value)) return { message: '[circular]' };
  if (depth >= maxDepth) {
    return {
      name: safeMessage(value.name ?? value.constructor?.name ?? 'Error'),
      message: safeMessage(value.message ?? String(value)),
      ...(typeof value.code === 'string' || typeof value.code === 'number' ? { code: value.code } : {}),
      '[truncated]': `cause chain deeper than ${maxDepth}`,
    };
  }
  seen.add(value);
  try {
    const out = {
      name: safeMessage(value.name ?? value.constructor?.name ?? 'Error'),
      message: safeMessage(value.message ?? String(value)),
    };
    if (typeof value.code === 'string') out.code = safeMessage(value.code);
    else if (typeof value.code === 'number' || typeof value.code === 'boolean') out.code = value.code;
    for (const key of ['level', 'fatal', 'errno', 'syscall']) {
      if (value[key] !== undefined) out[key] = safeDetails(value[key]);
    }
    if (typeof value.stack === 'string') out.stack = safeMessage(value.stack);
    const properties = {};
    for (const key of Object.keys(value)) {
      if (ERROR_KEYS.has(key)) continue;
      properties[key] = value[key];
    }
    if (Object.keys(properties).length > 0) out.properties = safeDetails(properties);
    if (value.details !== undefined) out.details = safeDetails(value.details);
    if (value.cause !== undefined) {
      out.cause = serializeError(value.cause, { depth: depth + 1, seen, maxDepth });
    }
    if (Array.isArray(value.errors) && value.errors.length > 0) {
      out.errors = value.errors.slice(0, MAX_AGGREGATE_ERRORS)
        .map((item) => serializeError(item, { depth: depth + 1, seen, maxDepth }));
      if (value.errors.length > MAX_AGGREGATE_ERRORS) {
        out.errorsTruncated = value.errors.length - MAX_AGGREGATE_ERRORS;
      }
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

function rotateFile(file, maxBackups) {
  if (maxBackups === 0) {
    rmSync(file, { force: true });
    return;
  }
  rmSync(`${file}.${maxBackups}`, { force: true });
  for (let index = maxBackups - 1; index >= 1; index -= 1) {
    try {
      renameSync(`${file}.${index}`, `${file}.${index + 1}`);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
  try {
    renameSync(file, `${file}.1`);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
}

function appendBounded(directory, name, text, maxBytes, maxBackups) {
  const file = path.join(directory, name);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  let size = 0;
  try {
    size = statSync(file).size;
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  const bytes = Buffer.byteLength(text);
  if (size > 0 && size + bytes > maxBytes) rotateFile(file, maxBackups);
  appendFileSync(file, text, { mode: 0o600 });
}

/**
 * Low-level log sink. Options are exposed for tests and for embedding the
 * logger in environments with a custom directory.
 */
export function createLogSink(options = {}) {
  const directory = path.resolve(options.directory ?? defaultLogDirectory());
  const level = normalizeLevel(options.level, LOG_DEFAULT_LEVEL);
  const threshold = LOG_LEVELS[level];
  const maxBytes = positiveInteger(options.maxBytes, LOG_MAX_BYTES);
  const errorMaxBytes = positiveInteger(options.errorMaxBytes ?? options.maxBytes, LOG_ERROR_MAX_BYTES);
  const maxBackups = nonNegativeInteger(options.maxBackups, LOG_MAX_BACKUPS);
  const errorMaxBackups = nonNegativeInteger(options.errorMaxBackups ?? options.maxBackups, LOG_MAX_BACKUPS);
  const traceMaxBytes = positiveInteger(options.traceMaxBytes, LOG_MAX_BYTES);
  const traceMaxBackups = nonNegativeInteger(options.traceMaxBackups ?? options.maxBackups, LOG_MAX_BACKUPS);
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const files = {
    log: options.logFile ?? 'manager.log',
    errors: options.errorFile ?? 'manager-errors.log',
    trace: options.traceFile ?? 'auto-connect.log',
  };
  const onInternalError = typeof options.onInternalError === 'function' ? options.onInternalError : null;

  function buildRecord(levelName, scope, message, fields) {
    const input = fields && typeof fields === 'object' && !Array.isArray(fields) ? { ...fields } : {};
    for (const key of Object.keys(input)) {
      if (input[key] === undefined) delete input[key];
    }
    let error;
    if (Object.hasOwn(input, 'error')) {
      error = input.error;
      delete input.error;
    }
    const clean = redactSensitive(safeDetails(input));
    const context = clean && typeof clean === 'object' && !Array.isArray(clean) ? clean : {};
    const record = {
      time: new Date(now()).toISOString(),
      level: levelName,
      scope: safeMessage(scope ?? 'workspace-shell').slice(0, 128),
      ...context,
    };
    if (error !== undefined) {
      record.error = redactSensitive(serializeError(error));
      if (record.code === undefined && record.error.code !== undefined) record.code = record.error.code;
      if (record.stack === undefined && record.error.stack !== undefined) record.stack = record.error.stack;
    }
    record.message = safeMessage(message);
    return record;
  }

  function write(levelName, scope, message, fields = {}) {
    const numeric = LOG_LEVELS[levelName];
    if (numeric === undefined || numeric < threshold) return false;
    try {
      const record = buildRecord(levelName, scope, message, fields);
      const line = `${JSON.stringify(record)}\n`;
      appendBounded(directory, files.log, line, maxBytes, maxBackups);
      if (levelName === 'error') {
        appendBounded(directory, files.errors, line, errorMaxBytes, errorMaxBackups);
      }
      return true;
    } catch (error) {
      try { onInternalError?.(error); } catch { /* diagnostics must never throw */ }
      return false;
    }
  }

  /** Legacy plain-text SSH trace line; kept human-readable for existing readers. */
  function trace(message) {
    if (threshold > LOG_LEVELS.debug) return false;
    try {
      const text = safeMessage(message).replace(/\r?\n/gu, '\\n');
      const line = `${new Date(now()).toISOString()} ${text}\n`;
      appendBounded(directory, files.trace, line, traceMaxBytes, traceMaxBackups);
      return true;
    } catch (error) {
      try { onInternalError?.(error); } catch { /* diagnostics must never throw */ }
      return false;
    }
  }

  return Object.freeze({
    directory,
    level,
    files: Object.freeze({ ...files }),
    enabled(levelName) {
      const numeric = LOG_LEVELS[levelName];
      return numeric !== undefined && numeric >= threshold;
    },
    write,
    trace,
  });
}

let defaultSink = null;
let configuredSink = null;

function currentSink() {
  if (configuredSink) return configuredSink;
  if (!defaultSink) defaultSink = createLogSink({ level: defaultLogLevel() });
  return defaultSink;
}

function makeLogger(scope, baseFields, getSink) {
  const emit = (level) => (message, fields = {}) => {
    const sink = getSink();
    const merged = { ...baseFields, ...(fields && typeof fields === 'object' && !Array.isArray(fields) ? fields : {}) };
    return sink.write(level, scope, message, merged);
  };
  return Object.freeze({
    debug: emit('debug'),
    info: emit('info'),
    warn: emit('warn'),
    error: emit('error'),
    trace(message) { return getSink().trace(message); },
    enabled(level) { return getSink().enabled(level); },
    child(extraFields = {}, childScope = scope) {
      return makeLogger(childScope, { ...baseFields, ...extraFields }, getSink);
    },
  });
}

/** Logger bound to the shared host log sink. */
export function getLogger(scope = 'workspace-shell', fields = {}) {
  return makeLogger(scope, fields, currentSink);
}

/** Standalone logger with its own sink (primarily for tests and tools). */
export function createLogger(scope = 'workspace-shell', options = {}) {
  const sink = createLogSink(options);
  return makeLogger(scope, options.fields ?? {}, () => sink);
}

/** Replace the shared sink; useful in tests and controlled diagnostic runs. */
export function configureLogging(options = {}) {
  configuredSink = createLogSink(options);
  return configuredSink;
}

/** Restore environment-driven default logging (tests). */
export function resetLogging() {
  configuredSink = null;
  defaultSink = null;
}
