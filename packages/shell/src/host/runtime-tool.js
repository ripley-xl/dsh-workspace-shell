import { isAbsolute } from 'node:path';

const TOOL_NAME = 'workspace_runtime', OPERATIONS = ['list', 'start_web', 'start_tui', 'stop'];
const IMPACTFUL_OPERATIONS = new Set(['start_web', 'start_tui', 'stop']), INPUT_FIELDS = new Set(['operation', 'profile', 'cwd', 'id', 'cols', 'rows']);
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u, SAFE_ERROR_CODE = /^[A-Z][A-Z0-9_]{0,63}$/u;
const MAX_CATALOG_ITEMS = 128, MAX_PATH_LENGTH = 4096, PHASES = ['starting', 'running', 'stopping', 'exited', 'failed'];
const TAB_HINT = 'Select this profile from the workspace tab strip. This tool does not open a GUI tab.';
const field = (type) => (required = false) => ({ type, ...(required ? { required: true } : {}) });
const stringField = field('string'), booleanField = field('boolean');
const object = (properties) => ({ type: 'object', additionalProperties: false, properties });
const arrayOf = (items) => ({ type: 'array', items });
const OUTPUT_SCHEMA = object({
  status: { type: 'string', required: true, enum: ['ok', 'started', 'stopped', 'error'] }, operation: { type: 'string', enum: OPERATIONS },
  code: stringField(), id: stringField(), profile: stringField(), hint: stringField(), currentProfile: stringField(), defaultCwd: stringField(), canStop: booleanField(), truncated: booleanField(),
  profiles: arrayOf(object({ id: stringField(true), isCurrent: booleanField(true), web: booleanField(true), tui: booleanField(true) })),
  runtimes: arrayOf(object({ id: stringField(true), kind: { type: 'string', required: true, enum: ['web', 'tui'] }, profileId: stringField(true), phase: { type: 'string', required: true, enum: PHASES }, canStop: booleanField() })),
});
const identifier = (value) => typeof value === 'string' && IDENTIFIER.test(value) && value !== '.' && value !== '..';
const safePath = (value) => typeof value === 'string' && value.length > 0 && value.length <= MAX_PATH_LENGTH && isAbsolute(value) && !/[\0\r\n]/u.test(value);
const errorResult = (code) => ({ status: 'error', code });
const safeError = (error) => errorResult(error?.safe === true && typeof error?.code === 'string' && SAFE_ERROR_CODE.test(error.code) ? error.code : 'RUNTIME_OPERATION_FAILED');
function normalizeInput(args) {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return { error: 'INVALID_INPUT' };
  if (Object.keys(args).some((key) => !INPUT_FIELDS.has(key)) || !OPERATIONS.includes(args.operation)) return { error: 'INVALID_INPUT' };
  const operation = args.operation, neutral = { ...args };
  for (const key of ['profile', 'cwd', 'id']) if (neutral[key] === '') delete neutral[key];
  if (operation !== 'start_tui') { if (neutral.cols === 80) delete neutral.cols; if (neutral.rows === 24) delete neutral.rows; }
  args = neutral;
  const absent = (...keys) => keys.every((key) => args[key] === undefined);
  if (operation === 'list') return absent('profile', 'cwd', 'id', 'cols', 'rows') ? { operation } : { error: 'INVALID_INPUT' };
  if (operation === 'stop') return identifier(args.id) && absent('profile', 'cwd', 'cols', 'rows') ? { operation, id: args.id } : { error: 'INVALID_INPUT' };
  if (!identifier(args.profile) || args.id !== undefined) return { error: 'INVALID_INPUT' };
  if (operation === 'start_web') return absent('cwd', 'cols', 'rows') ? { operation, profile: args.profile } : { error: 'INVALID_INPUT' };
  if (!safePath(args.cwd)) return { error: 'INVALID_INPUT' };
  const cols = args.cols ?? 80, rows = args.rows ?? 24, valid = (value, max) => Number.isInteger(value) && value >= 1 && value <= max;
  if (!valid(cols, 1000) || !valid(rows, 500)) return { error: 'INVALID_INPUT' };
  return { operation, profile: args.profile, cwd: args.cwd, cols, rows };
}
const publicProfile = (value) => identifier(value?.id) ? { id: value.id, isCurrent: value.isCurrent === true, web: value.web === true, tui: value.tui === true } : null;
const publicRuntime = (value) => identifier(value?.id) && identifier(value?.profileId) && ['web', 'tui'].includes(value?.kind) && PHASES.includes(value?.phase)
  ? { id: value.id, kind: value.kind, profileId: value.profileId, phase: value.phase, ...(typeof value.canStop === 'boolean' ? { canStop: value.canStop } : {}) } : null;
function publicCatalog(value) {
  const profiles = Array.isArray(value?.profiles) ? value.profiles : [], runtimes = Array.isArray(value?.runtimes) ? value.runtimes : [];
  const result = { status: 'ok', operation: 'list', profiles: profiles.slice(0, MAX_CATALOG_ITEMS).map(publicProfile).filter(Boolean), runtimes: runtimes.slice(0, MAX_CATALOG_ITEMS).map(publicRuntime).filter(Boolean) };
  if (identifier(value?.currentProfile)) result.currentProfile = value.currentProfile;
  if (safePath(value?.defaultCwd)) result.defaultCwd = value.defaultCwd;
  if (typeof value?.canStop === 'boolean') result.canStop = value.canStop;
  if (profiles.length > MAX_CATALOG_ITEMS || runtimes.length > MAX_CATALOG_ITEMS) result.truncated = true;
  return result;
}
const confirm = (reason, en, zh) => ({ reason, displayReason: { en, zh } });
function askReason(args) {
  const operation = args?.operation, profile = identifier(args?.profile) ? args.profile : 'the requested profile';
  if (operation === 'stop') {
    const id = identifier(args?.id) ? ` "${args.id}"` : '', tail = 'This interrupts all Agents and foreground or parked sessions in that runtime.';
    return confirm(`Stop the owned runtime${id}. ${tail}`, `Stop the owned runtime${id}? ${tail}`, `停止此 Agent 拥有的运行时${id}？这会中断该运行时的全部 Agent、前台会话和暂存会话。`);
  }
  if (operation === 'start_tui') { const tail = 'Existing TUI runtimes stay running; profile settings and DSH_HOME data may be shared.';
    return confirm(`Start a new TUI runtime for profile "${profile}". ${tail}`, `Start a new TUI runtime for profile "${profile}"? ${tail}`, `为 profile“${profile}”新建独立 TUI 实例？现有 TUI 实例继续运行；profile 设置和 DSH_HOME 中的数据可能共享。`);
  }
  const tail = 'Confirm that no other Web or TUI Host process serves this profile.';
  return confirm(`Start a Web Host for profile "${profile}". ${tail}`, `Start a Web Host for profile "${profile}"? ${tail} The tool cannot discover external Host processes.`, `为 profile“${profile}”启动 Web Host？请确认该 profile 没有其它 Web 或 TUI Host 进程。工具无法发现外部 Host 进程。`);
}
async function candidateFor(service, ownerId, profile, operation) {
  const catalog = await service.catalog({ ownerId });
  if (catalog?.currentProfile === profile) return { error: 'CURRENT_PROFILE_USE_LOCAL' };
  const candidate = Array.isArray(catalog?.profiles) ? catalog.profiles.find((item) => item?.id === profile) : null;
  if (!candidate) return { error: 'PROFILE_NOT_FOUND' };
  if (operation === 'start_web' && candidate.web !== true) return { error: 'PROFILE_NOT_FOUND' };
  if (operation === 'start_tui' && candidate.tui !== true) return { error: 'TUI_NOT_INSTALLED' };
  return { catalog };
}
async function execute(service, input, exec) {
  if (!exec?.agent) throw new Error('workspace_runtime requires an agent Session');
  const args = normalizeInput(input); if (args.error) return errorResult(args.error);
  const ownerId = `agent-${exec.agent.id}`;
  try {
    if (args.operation === 'list') return publicCatalog(await service.catalog({ ownerId }));
    if (args.operation === 'stop') { await service.stop({ runtimeId: args.id, ownerId }); return { status: 'stopped', operation: 'stop', id: args.id }; }
    const { error } = await candidateFor(service, ownerId, args.profile, args.operation);
    if (error) return errorResult(error);
    const opened = await (args.operation === 'start_web'
      ? service.openWeb({ profileId: args.profile, ownerId, confirmIndependentHost: true, signal: exec.signal })
      : service.openTui({ profileId: args.profile, ownerId, cwd: args.cwd, cols: args.cols, rows: args.rows, confirmIndependentHost: true, signal: exec.signal }));
    if (!identifier(opened?.runtimeId)) return errorResult('INVALID_RUNTIME_RESULT');
    return { status: 'started', operation: args.operation, id: opened.runtimeId, profile: args.profile, hint: TAB_HINT };
  } catch (error) { return safeError(error); }
}
export function registerWorkspaceRuntimeTool(ctx, service, { defineTool } = {}) {
  if (typeof defineTool !== 'function') throw new TypeError('defineTool is required');
  let unregisterTool, unregisterMiddleware;
  try {
    unregisterMiddleware = ctx.on('tools/pre-execute', async (exec, next) => {
      if (exec?.name !== TOOL_NAME) return next();
      const operation = exec.arguments?.operation;
      if (operation === 'list') return next(); if (!IMPACTFUL_OPERATIONS.has(operation)) return { kind: 'deny', reason: 'INVALID_INPUT' };
      return { kind: 'ask', ...askReason(exec.arguments) };
    });
    unregisterTool = ctx.tools.register(defineTool({
      name: TOOL_NAME,
      description: 'List or manage only plugin-owned local Host runtimes. Web Hosts are exclusive per profile. Each TUI start creates an independent PTY and may share profile settings and DSH_HOME data. Stopping an owned TUI runtime interrupts all its Agents and foreground or parked sessions. This tool never installs a TUI, runs arbitrary commands, returns terminal output, or opens a GUI tab.',
      parameters: {
        operation: { type: 'string', required: true, enum: OPERATIONS, description: 'list reads the catalog; start_web/start_tui prepare a Host runtime; stop terminates an owned runtime.' },
        profile: { type: 'string', description: 'Used for start_web/start_tui: an existing prepared profile id, not the current profile. Leave blank for list and stop.' },
        cwd: { type: 'string', description: 'Required for start_tui: an absolute working directory for this independent runtime. Not accepted for list, stop, or start_web.' },
        id: { type: 'string', description: 'Used for stop: a plugin-owned runtime id returned by list or a start operation. Leave blank for other operations.' },
        cols: { type: 'integer', description: 'Used for start_tui: terminal columns from 1 to 1000. Keep the default 80 for other operations.' },
        rows: { type: 'integer', description: 'Used for start_tui: terminal rows from 1 to 500. Keep the default 24 for other operations.' },
      },
      isConcurrencySafe: (args) => args?.operation === 'list',
      output: { schema: OUTPUT_SCHEMA, render: (_args, value) => [{ type: 'text', text: value.status === 'error' ? `workspace_runtime failed: ${value.code ?? 'RUNTIME_OPERATION_FAILED'}` : JSON.stringify(value) }] },
      execute: (args, exec) => execute(service, args, exec),
    }));
  } catch (error) { unregisterTool?.(); unregisterMiddleware?.(); throw error; }
  let disposed = false;
  return () => { if (disposed) return; disposed = true; try { unregisterTool?.(); } finally { unregisterMiddleware?.(); } };
}
