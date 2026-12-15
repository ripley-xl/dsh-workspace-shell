import assert from 'node:assert/strict';
import test from 'node:test';
import { announcedUrl, createAuthenticatedUrlSource } from '../../packages/guest/src/host/authenticated-url.js';

const microtask = () => new Promise((resolve) => queueMicrotask(resolve));

function eventContext() {
  const listeners = [];
  return {
    listeners,
    ctx: { on(name, listener) { listeners.push({ name, listener }); return () => listeners.splice(listeners.findIndex((item) => item.listener === listener), 1); } },
    emit(baseUrl, entries) { for (const { name, listener } of [...listeners]) if (name === 'webserver/entry-url') listener(baseUrl, entries); },
  };
}

test('captures the signed entry another provider pushes after this listener', async () => {
  const events = eventContext();
  const source = createAuthenticatedUrlSource(events.ctx, 'http://127.0.0.1:4321');
  // A second listener models Token, which appends its entry during the same emit.
  events.ctx.on('webserver/entry-url', (_baseUrl, entries) => entries.push({ label: 'dsh web', url: 'http://127.0.0.1:4321/?token=secret', open: true }));
  assert.equal(source.url(), 'http://127.0.0.1:4321/');
  events.emit('http://127.0.0.1:4321/', []);
  assert.equal(await source.ready, 'http://127.0.0.1:4321/?token=secret');
  assert.equal(source.url(), 'http://127.0.0.1:4321/?token=secret');
  source.dispose();
  assert.equal(events.listeners.filter((item) => item.name === 'webserver/entry-url').length, 1, 'dispose removed only this listener');
});

test('ignores entries for another origin and entries without a credential', async () => {
  const events = eventContext();
  const source = createAuthenticatedUrlSource(events.ctx, 'http://127.0.0.1:4321/');
  events.emit('http://127.0.0.1:4321/', [
    { label: 'other', url: 'http://127.0.0.1:9999/?token=other' },
    { label: 'plain', url: 'http://127.0.0.1:4321/' },
  ]);
  assert.equal(await source.ready, null);
  assert.equal(source.url(), 'http://127.0.0.1:4321/');
  source.dispose();
});

test('a Host without an announced URL falls back after the bounded wait', async () => {
  const events = eventContext();
  const source = createAuthenticatedUrlSource(events.ctx, 'http://127.0.0.1:4321/');
  const url = await announcedUrl(source, 10);
  assert.equal(url, 'http://127.0.0.1:4321/');
  source.dispose();
});

test('an invalid origin never produces a page URL', async () => {
  const events = eventContext();
  const source = createAuthenticatedUrlSource(events.ctx, 'file:///tmp/not-a-host');
  assert.equal(source.url(), null);
  assert.equal(await announcedUrl(source, 10), null);
  source.dispose();
});

test('a source created before its Web Server learns the origin later', async () => {
  const events = eventContext();
  let origin = null;
  const source = createAuthenticatedUrlSource(events.ctx, () => origin);
  assert.equal(source.url(), null, 'no origin yet');
  events.ctx.on('webserver/entry-url', (_baseUrl, entries) => entries.push({ label: 'dsh web', url: 'http://127.0.0.1:4321/?token=late' }));
  events.emit('http://127.0.0.1:4321/', []);
  await microtask();
  assert.equal(source.url(), null, 'an unknown origin is never guessed');
  origin = 'http://127.0.0.1:4321/';
  assert.equal(source.url(), 'http://127.0.0.1:4321/?token=late');
  source.dispose();
});

test('the captured URL is the one a session Host hands to another window', async () => {
  const events = eventContext();
  const source = createAuthenticatedUrlSource(events.ctx, 'http://127.0.0.1:4321');
  events.ctx.on('webserver/entry-url', (_baseUrl, entries) => entries.push({ label: 'dsh web', url: 'http://127.0.0.1:4321/?token=abc' }));
  events.emit('http://127.0.0.1:4321/', []);
  await microtask();
  assert.equal(source.url(), 'http://127.0.0.1:4321/?token=abc');
  source.dispose();
});
