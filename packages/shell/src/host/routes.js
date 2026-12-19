import { readFile } from 'node:fs/promises';
import { createJobStore } from 'dsh-workspace-guest/session-host';
import { getLogger } from './logging.js';
import { validateTabAppearance, validateTabOrder } from './workspace-preferences-store.js';

const log = getLogger('workspace-shell.routes');
const PREFIX = '/api/workspace-shell', MAX_BODY = 128 * 1024;
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/, SAFE = /^[A-Z][A-Z0-9_]{0,63}$/;
const terminalHtml = '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Workspace terminal</title><link rel="stylesheet" href="' + PREFIX + '/assets/xterm.css"><style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#11151d;color:#d8dee9;font:12px monospace}body{display:flex;flex-direction:column}#terminal{flex:1;min-width:0;min-height:0;padding:4px;box-sizing:border-box}#status{min-height:18px;padding:2px 7px;box-sizing:border-box;color:#aab5c5;white-space:pre-wrap}.xterm{height:100%}</style></head><body><div id="terminal"></div><div id="status" role="status"></div><script src="' + PREFIX + '/assets/xterm.js"></script><script src="' + PREFIX + '/assets/addon-fit.js"></script><script src="' + PREFIX + '/assets/terminal-document.js"></script></body></html>';
const common = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
const safeCode = (error) => error?.safe === true && SAFE.test(error.code) ? error.code : 'WORKSPACE_REQUEST_FAILED';
const invalid = (code = 'INVALID_INPUT') => Object.assign(new Error(code), { code, safe: true });
const pick = (input, ...keys) => Object.fromEntries(keys.map((key) => [key, input[key]]));
const json = (body, status = 200) => Response.json(body, { status, headers: common });
async function body(request) {
  if ((request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase() !== 'application/json') throw invalid();
  const length = Number(request.headers.get('content-length'));
  if (Number.isFinite(length) && length > MAX_BODY) throw invalid('REQUEST_TOO_LARGE');
  const reader = request.body?.getReader();
  if (!reader) throw invalid();
  const chunks = [];
  let bytes = 0;
  try {
    for (let part; !(part = await reader.read()).done;) {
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
  const jobs = createJobStore({ codeOf: (cause) => cause?.safe === true && SAFE.test(cause.code) ? cause.code : 'WORKSPACE_REQUEST_FAILED' });
  releases.push(() => { jobs.dispose(); return Promise.resolve(); });
  const savePreference = async (input, validate, write) => {
    let value;
    try { value = validate(input); } catch { throw invalid(); }
    return preferences ? { saved: await write(value) } : { saved: false };
  };
  const handlers = {
    '/catalog': (input) => service.catalog(pick(input, 'ownerId')),
    '/web/open': (input, signal, progress) => service.openWeb({ profileId: input.profileId, ownerId: input.ownerId, confirmIndependentHost: input.confirmIndependentHost === true, signal, onProgress: progress }),
    '/web/attach': (input) => service.attachWeb(pick(input, 'runtimeId', 'ownerId')),
    // A Host discovered through its card was not spawned by this Desktop; its
    // authenticated URL is resolved on demand instead of living in the catalog.
    '/web/attach-discovered': (input) => service.attachDiscovered(pick(input, 'instanceId', 'ownerId')),
    '/tui/open': (input, signal) => service.openTui({ profileId: input.profileId, ownerId: input.ownerId, cwd: input.cwd, cols: input.cols, rows: input.rows, confirmIndependentHost: input.confirmIndependentHost === true, command: input.command, signal }),
    '/terminal/read': (input) => service.readTerminal(pick(input, 'runtimeId', 'ownerId', 'afterSeq')),
    '/terminal/write': (input) => service.writeTerminal(pick(input, 'runtimeId', 'ownerId', 'data')),
    '/terminal/resize': (input) => service.resizeTerminal(pick(input, 'runtimeId', 'ownerId', 'cols', 'rows')),
    '/runtime/stop': (input) => service.stop(pick(input, 'runtimeId', 'ownerId')),
    '/hosts/upgrade': (input) => service.upgrade(pick(input, 'runtimeId', 'ownerId', 'profileId')),
    '/runtime/close-owner': async (input) => {
      if (typeof input.ownerId !== 'string' || !ID.test(input.ownerId)) throw invalid();
      if (!Array.isArray(input.runtimeIds) || input.runtimeIds.length > 1024 || input.runtimeIds.some((id) => typeof id !== 'string' || !ID.test(id))) throw invalid();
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
    '/tab-order/set': (input) => savePreference(input, (value) => validateTabOrder({ version: 1, order: value.order }).order, (order) => preferences.writeOrder(order)),
    '/tab-appearance/get': async () => preferences ? preferences.readAppearance() : { entries: [], available: false },
    '/tab-appearance/set': (input) => savePreference(input, (value) => validateTabAppearance({ version: 1, entries: value.entries }).entries, (entries) => preferences.writeAppearance(entries)),
  };
  const jobHandlers = new Set(['/web/open', '/tui/open', '/runtime/stop', '/hosts/upgrade', '/runtime/close-owner']);
  let disposal;
  const dispose = () => {
    if (disposal) return disposal;
    disposal = Promise.allSettled(releases.splice(0).reverse().map((release) => Promise.resolve().then(release)))
      .then((results) => {
        const rejected = results.filter((item) => item.status === 'rejected');
        if (rejected.length > 0) {
          log.error('workspace-shell route disposal failed', {
            event: 'routes.dispose.failed', rejected: rejected.length,
            errors: rejected.map((item) => item.reason),
          });
          throw invalid('WORKSPACE_ROUTE_DISPOSE_FAILED');
        }
      });
    disposal.catch((error) => {
      log.error('workspace-shell route disposal rejected', { event: 'routes.dispose.rejected', error });
    });
    return disposal;
  };
  const add = (path, methods, fetch) => releases.push(ctx.connection.fetch.register({ path: PREFIX + path, methods, requestBody: 'buffered', fetch }));
  const statusOf = { REQUEST_TOO_LARGE: 413, WORKSPACE_JOB_NOT_FOUND: 404, RUNTIME_OWNER_MISMATCH: 403, WORKSPACE_REQUEST_FAILED: 500 };
  try {
    for (const [path, handler] of Object.entries(handlers)) {
      add(path, ['POST'], async (request) => {
        const startedAt = Date.now();
        try {
          const input = await body(request);
          if (jobHandlers.has(path)) {
            const kind = 'workspace-shell:' + path.slice(1);
            const id = jobs.start(kind, async (signal, progress) => {
              const jobStartedAt = Date.now();
              try {
                const result = await handler(input, signal, progress);
                log.info('workspace-shell job completed', {
                  event: 'job.completed', method: 'JOB', path: PREFIX + path, jobKind: kind, jobId: id,
                  durationMs: Date.now() - jobStartedAt,
                });
                return result;
              } catch (error) {
                log.error('workspace-shell job failed', {
                  event: 'job.failed', method: 'JOB', path: PREFIX + path, jobKind: kind, jobId: id,
                  code: safeCode(error), error, durationMs: Date.now() - jobStartedAt,
                });
                throw error;
              }
            });
            log.info('workspace-shell job accepted', {
              event: 'job.accepted', method: 'JOB', path: PREFIX + path, jobKind: kind, jobId: id,
              durationMs: Date.now() - startedAt,
            });
            return json({ ok: true, job: { id } }, 202);
          }
          const result = (await handler(input, request.signal)) ?? null;
          log.debug('workspace-shell route completed', {
            event: 'http.route.completed', method: request.method, path: PREFIX + path,
            durationMs: Date.now() - startedAt,
          });
          return json({ ok: true, result });
        } catch (error) {
          const code = safeCode(error);
          log.error('workspace-shell route failed', {
            event: 'http.route.failed', method: request.method, path: PREFIX + path,
            code, error, durationMs: Date.now() - startedAt,
          });
          return json({ ok: false, error: { code } }, statusOf[code] ?? 400);
        }
      });
    }
    add('/terminal', ['GET'], async () => new Response(terminalHtml, { headers: { ...common, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'", 'referrer-policy': 'no-referrer' } }));
    for (const [name, type] of Object.entries({ 'xterm.js': 'text/javascript', 'addon-fit.js': 'text/javascript', 'terminal-document.js': 'text/javascript', 'xterm.css': 'text/css' })) {
      add('/assets/' + name, ['GET'], async () => {
        try {
          return new Response(await readFile(new URL(name, assetRoot)), { headers: { ...common, 'content-type': type + '; charset=utf-8' } });
        } catch (error) {
          log.error('workspace-shell asset unavailable', { event: 'asset.read.failed', asset: name, error });
          return new Response('Asset unavailable', { status: 503, headers: common });
        }
      });
    }
  } catch (error) {
    log.error('workspace-shell route registration failed', { event: 'routes.register.failed', error });
    dispose();
    throw invalid('WORKSPACE_ROUTES_UNAVAILABLE');
  }
  return dispose;
}
