import { readFile } from 'node:fs/promises';
import { createJobStore } from 'dsh-workspace-guest/session-host';
import { validateTabAppearance, validateTabOrder } from './workspace-preferences-store.js';

const PREFIX = '/api/workspace-shell';
const MAX_BODY = 128 * 1024;
const terminalHtml = '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Workspace terminal</title><link rel="stylesheet" href="' + PREFIX + '/assets/xterm.css"><style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#11151d;color:#d8dee9;font:12px monospace}body{display:flex;flex-direction:column}#terminal{flex:1;min-width:0;min-height:0;padding:4px;box-sizing:border-box}#status{min-height:18px;padding:2px 7px;box-sizing:border-box;color:#aab5c5;white-space:pre-wrap}.xterm{height:100%}</style></head><body><div id="terminal"></div><div id="status" role="status"></div><script src="' + PREFIX + '/assets/xterm.js"></script><script src="' + PREFIX + '/assets/addon-fit.js"></script><script src="' + PREFIX + '/assets/terminal-document.js"></script></body></html>';
const common = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
function safeCode(error) { return error?.safe === true && /^[A-Z][A-Z0-9_]{0,63}$/.test(error.code) ? error.code : 'WORKSPACE_REQUEST_FAILED'; }
function invalid(code = 'INVALID_INPUT') { return Object.assign(new Error(code), { code, safe: true }); }
async function body(request) {
  if ((request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase() !== 'application/json') throw invalid();
  const length = Number(request.headers.get('content-length'));
  if (Number.isFinite(length) && length > MAX_BODY) throw invalid('REQUEST_TOO_LARGE');
  const reader = request.body?.getReader();
  if (!reader) throw invalid();
  const chunks = []; let bytes = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > MAX_BODY) { await reader.cancel().catch(() => {}); throw invalid('REQUEST_TOO_LARGE'); }
      chunks.push(part.value);
    }
  } finally { reader.releaseLock(); }
  let value;
  try { value = JSON.parse(Buffer.concat(chunks, bytes).toString('utf8')); } catch { throw invalid(); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  return value;
}

export function registerShellRoutes(ctx, service, { assetRoot = new URL('../../assets/', import.meta.url), preferences = null } = {}) {
  const releases = [];
  // Opening a Web or TUI Host, stopping one and upgrading a profile wait on
  // subprocess startup and exit — up to the 30 s startup budget. They run as
  // local jobs so every request returns immediately and DSH Desktop's update
  // hand-off (a 10 s drain of in-flight /api requests) never stalls on them.
  const jobs = createJobStore({
    codeOf: (cause) => cause?.safe === true && /^[A-Z][A-Z0-9_]{0,63}$/u.test(cause.code) ? cause.code : 'WORKSPACE_REQUEST_FAILED',
  });
  releases.push(() => { jobs.dispose(); return Promise.resolve(); });
  const handlers = {
    '/catalog': (input) => service.catalog({ ownerId: input.ownerId }),
    '/web/open': (input, signal) => service.openWeb({ profileId: input.profileId, ownerId: input.ownerId, confirmIndependentHost: input.confirmIndependentHost === true, signal }),
    '/web/attach': (input) => service.attachWeb({ runtimeId: input.runtimeId, ownerId: input.ownerId }),
    // A Host discovered through its card was not spawned by this Desktop; its
    // authenticated URL is resolved on demand instead of living in the catalog.
    '/web/attach-discovered': (input) => service.attachDiscovered({ instanceId: input.instanceId, ownerId: input.ownerId }),
    '/tui/open': (input, signal) => service.openTui({ profileId: input.profileId, ownerId: input.ownerId, cwd: input.cwd, cols: input.cols, rows: input.rows, confirmIndependentHost: input.confirmIndependentHost === true, command: input.command, signal }),
    '/terminal/read': (input) => service.readTerminal({ runtimeId: input.runtimeId, ownerId: input.ownerId, afterSeq: input.afterSeq }),
    '/terminal/write': (input) => service.writeTerminal({ runtimeId: input.runtimeId, ownerId: input.ownerId, data: input.data }),
    '/terminal/resize': (input) => service.resizeTerminal({ runtimeId: input.runtimeId, ownerId: input.ownerId, cols: input.cols, rows: input.rows }),
    '/runtime/stop': (input) => service.stop({ runtimeId: input.runtimeId, ownerId: input.ownerId }),
    '/hosts/upgrade': (input) => service.upgrade({ runtimeId: input.runtimeId, ownerId: input.ownerId, profileId: input.profileId }),
    '/runtime/close-owner': async (input) => {
      if (typeof input.ownerId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(input.ownerId)) throw invalid();
      if (!Array.isArray(input.runtimeIds) || input.runtimeIds.length > 1024 || input.runtimeIds.some((id) => typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id))) throw invalid();
      const ids = new Set(input.runtimeIds);
      const catalog = await service.catalog({ ownerId: input.ownerId });
      const owned = catalog.runtimes.filter((item) => ids.has(item.id) && item.canStop === true && item.kind === 'tui' && ['starting', 'running', 'stopping'].includes(item.phase));
      const results = await Promise.allSettled(owned.map((item) => service.stop({ runtimeId: item.id, ownerId: input.ownerId })));
      if (results.some((item) => item.status === 'rejected')) throw invalid('RUNTIME_STOP_FAILED');
      return { stopped: owned.length };
    },
    '/job/get': (input) => {
      const job = jobs.get(input.id);
      if (!job) throw invalid('WORKSPACE_JOB_NOT_FOUND');
      return job;
    },
    '/job/cancel': (input) => ({ cancelled: jobs.cancel(input.id) }),
    // Tab order and appearance are per-profile UI preferences: unavailable
    // storage reports empty reads and unsaved writes instead of failing tab
    // creation on the Client.
    '/tab-order/get': async () => ({ order: preferences ? await preferences.readOrder() : [] }),
    '/tab-order/set': async (input) => {
      let order;
      try { order = validateTabOrder({ version: 1, order: input.order }).order; } catch { throw invalid(); }
      if (!preferences) return { saved: false };
      return { saved: await preferences.writeOrder(order) };
    },
    '/tab-appearance/get': async () => {
      if (!preferences) return { entries: [], available: false };
      return preferences.readAppearance();
    },
    '/tab-appearance/set': async (input) => {
      let entries;
      try { entries = validateTabAppearance({ version: 1, entries: input.entries }).entries; } catch { throw invalid(); }
      if (!preferences) return { saved: false };
      return { saved: await preferences.writeAppearance(entries) };
    },
  };
  const jobHandlers = new Set(['/web/open', '/tui/open', '/runtime/stop', '/hosts/upgrade', '/runtime/close-owner']);
  let disposal;
  const dispose = () => {
    if (disposal) return disposal;
    disposal = Promise.allSettled(releases.splice(0).reverse().map((release) => Promise.resolve().then(release))).then((results) => { if (results.some((item) => item.status === 'rejected')) throw invalid('WORKSPACE_ROUTE_DISPOSE_FAILED'); });
    disposal.catch(() => {}); return disposal;
  };
  try {
    for (const [path, handler] of Object.entries(handlers)) releases.push(ctx.connection.fetch.register({ path: PREFIX + path, methods: ['POST'], requestBody: 'buffered', async fetch(request) {
      try {
        const input = await body(request);
        if (jobHandlers.has(path)) {
          const id = jobs.start('workspace-shell:' + path.slice(1), (signal) => handler(input, signal));
          return Response.json({ ok: true, job: { id } }, { status: 202, headers: common });
        }
        const result = await handler(input, request.signal);
        return Response.json({ ok: true, result: result ?? null }, { headers: common });
      } catch (error) {
        const code = safeCode(error);
        const status = code === 'REQUEST_TOO_LARGE' ? 413 : code === 'WORKSPACE_JOB_NOT_FOUND' ? 404 : code === 'RUNTIME_OWNER_MISMATCH' ? 403 : code === 'WORKSPACE_REQUEST_FAILED' ? 500 : 400;
        return Response.json({ ok: false, error: { code } }, { status, headers: common });
      }
    } }));
    releases.push(ctx.connection.fetch.register({ path: PREFIX + '/terminal', methods: ['GET'], requestBody: 'buffered', async fetch() {
      return new Response(terminalHtml, { headers: { ...common, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'", 'referrer-policy': 'no-referrer' } });
    } }));
    for (const [name, type] of Object.entries({ 'xterm.js': 'text/javascript', 'addon-fit.js': 'text/javascript', 'terminal-document.js': 'text/javascript', 'xterm.css': 'text/css' })) {
      releases.push(ctx.connection.fetch.register({ path: PREFIX + '/assets/' + name, methods: ['GET'], requestBody: 'buffered', async fetch() {
        try { return new Response(await readFile(new URL(name, assetRoot)), { headers: { ...common, 'content-type': type + '; charset=utf-8' } }); }
        catch { return new Response('Asset unavailable', { status: 503, headers: common }); }
      } }));
    }
  } catch (error) { dispose(); throw invalid('WORKSPACE_ROUTES_UNAVAILABLE'); }
  return dispose;
}
