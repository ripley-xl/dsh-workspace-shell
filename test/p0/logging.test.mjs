import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  createLogger,
  serializeError,
} from '../../packages/shell/src/host/logging.js';

function temporaryDirectory(t) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'dsh-shell-log-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function readJsonLines(file) {
  return readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

test('all log levels go to manager.log and errors also go to manager-errors.log', (t) => {
  const directory = temporaryDirectory(t);
  let clock = Date.parse('2026-12-19T03:00:00.000Z');
  const logger = createLogger('test.transport', { directory, now: () => clock++ });

  assert.equal(logger.debug('frame detail', { hostId: 'host-1', bytes: 42 }), true);
  assert.equal(logger.info('connected', { hostId: 'host-1', durationMs: 17 }), true);
  assert.equal(logger.warn('retrying', { hostId: 'host-1', attempt: 2 }), true);

  const cause = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET', errno: -54 });
  const error = new Error('SSH transport failed', { cause });
  error.code = 'SSH_CONNECTION_FAILED';
  error.details = {
    password: 'raw-password',
    token: 'raw-token',
    nested: { accessToken: 'raw-access-token', safe: 'kept' },
    headers: 'Authorization: Bearer raw-bearer',
  };
  assert.equal(logger.error('connect failed', {
    hostId: 'host-1',
    phase: 'authenticating',
    attempt: 1,
    skipped: undefined,
    credentials: { apiKey: 'raw-api-key' },
    error,
  }), true);

  const all = readJsonLines(path.join(directory, 'manager.log'));
  assert.deepEqual(all.map((entry) => entry.level), ['debug', 'info', 'warn', 'error']);
  assert.deepEqual(all.map((entry) => entry.scope), Array(4).fill('test.transport'));
  assert.equal(all[0].time, '2026-12-19T03:00:00.000Z');
  assert.equal(all[0].message, 'frame detail');
  assert.equal(all[0].bytes, 42);
  assert.equal(all[3].message, 'connect failed');
  assert.equal(all[3].code, 'SSH_CONNECTION_FAILED');
  assert.equal(all[3].phase, 'authenticating');
  assert.equal(Object.hasOwn(all[3], 'skipped'), false);
  assert.equal(all[3].credentials, '[redacted]');
  assert.equal(all[3].error.name, 'Error');
  assert.equal(all[3].error.message, 'SSH transport failed');
  assert.equal(all[3].error.code, 'SSH_CONNECTION_FAILED');
  assert.equal(all[3].error.cause.message, 'read ECONNRESET');
  assert.equal(all[3].error.cause.code, 'ECONNRESET');
  assert.equal(all[3].error.cause.errno, -54);
  assert.match(all[3].error.stack, /SSH transport failed/u);
  assert.match(all[3].stack, /SSH transport failed/u);
  assert.equal(all[3].error.details.password, '[redacted]');
  assert.equal(all[3].error.details.token, '[redacted]');
  assert.equal(all[3].error.details.nested.accessToken, '[redacted]');
  assert.equal(all[3].error.details.nested.safe, 'kept');
  assert.equal(JSON.stringify(all[3]).includes('raw-'), false);

  const errors = readJsonLines(path.join(directory, 'manager-errors.log'));
  assert.equal(errors.length, 1);
  assert.equal(errors[0].level, 'error');
  assert.equal(errors[0].message, 'connect failed');
  assert.equal(errors[0].code, 'SSH_CONNECTION_FAILED');
  assert.ok(errors[0].stack.includes('SSH transport failed'));
  assert.equal(JSON.stringify(errors[0]).includes('raw-'), false);
});

test('log level filtering suppresses debug records and trace output', (t) => {
  const directory = temporaryDirectory(t);
  const logger = createLogger('test.level', { directory, level: 'info' });
  assert.equal(logger.enabled('debug'), false);
  assert.equal(logger.enabled('info'), true);
  assert.equal(logger.debug('hidden detail', { step: 1 }), false);
  assert.equal(logger.info('visible event', { step: 2 }), true);
  assert.equal(logger.trace('hidden legacy line'), false);
  const all = readJsonLines(path.join(directory, 'manager.log'));
  assert.deepEqual(all.map((entry) => entry.message), ['visible event']);
  assert.equal(existsSync(path.join(directory, 'auto-connect.log')), false);
});

test('log rotation keeps bounded backups and the legacy trace remains plain text', (t) => {
  const directory = temporaryDirectory(t);
  const logger = createLogger('test.rotate', {
    directory,
    maxBytes: 900,
    errorMaxBytes: 900,
    maxBackups: 2,
    traceMaxBytes: 120,
    traceMaxBackups: 1,
    now: () => Date.parse('2026-12-19T03:10:00.000Z'),
  });
  for (let index = 0; index < 12; index += 1) {
    logger.info(`rotation event number ${index} with padding ${'x'.repeat(180)}`, { index });
  }
  for (let index = 0; index < 4; index += 1) {
    const error = new Error(`failure ${index}`);
    error.stack = `Error: failure ${index}\n    at test (${'y'.repeat(80)}:1:1)`;
    logger.error(`error ${index}`, { error });
  }
  for (let index = 0; index < 5; index += 1) logger.trace(`trace line ${index}`);

  assert.equal(existsSync(path.join(directory, 'manager.log')), true);
  assert.equal(existsSync(path.join(directory, 'manager.log.1')), true);
  assert.equal(existsSync(path.join(directory, 'manager.log.2')), true);
  assert.equal(existsSync(path.join(directory, 'manager.log.3')), false);
  assert.ok(statSync(path.join(directory, 'manager.log')).size <= 900);
  assert.ok(statSync(path.join(directory, 'manager.log.1')).size <= 900);
  assert.equal(existsSync(path.join(directory, 'manager-errors.log.1')), true);
  assert.equal(existsSync(path.join(directory, 'manager-errors.log.3')), false);
  const trace = readFileSync(path.join(directory, 'auto-connect.log'), 'utf8');
  assert.match(trace, /^\d{4}-\d{2}-\d{2}T/u);
  assert.match(trace, /trace line 4/u);
  assert.equal(existsSync(path.join(directory, 'auto-connect.log.1')), true);
  assert.equal(existsSync(path.join(directory, 'auto-connect.log.2')), false);
});

test('serializeError bounds deep cause chains and circular references', () => {
  let current = new Error('root');
  for (let depth = 0; depth < 12; depth += 1) current = new Error(`level ${depth}`, { cause: current });
  const serialized = serializeError(current);
  let node = serialized;
  let depth = 0;
  while (node.cause) { node = node.cause; depth += 1; }
  assert.equal(depth, 5);
  assert.match(node['[truncated]'], /deeper than 5/u);
  const first = new Error('first');
  const second = new Error('second', { cause: first });
  first.cause = second;
  const cyclic = serializeError(first);
  assert.equal(cyclic.message, 'first');
  assert.equal(cyclic.cause.message, 'second');
  assert.equal(cyclic.cause.cause.message, '[circular]');
});
