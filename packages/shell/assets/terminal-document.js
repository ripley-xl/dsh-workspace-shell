// This document has no Host transport or runtime identifiers.
function startTerminalDocument(window, document) {
  const origin = window.location.protocol === 'dsh-app:' ? window.location.protocol + '//' + window.location.host : window.location.origin;
  const safely = (fn) => {
    try {
      const result = fn(); if (result && typeof result.then === 'function') Promise.resolve(result).catch(() => {}); return result;
    } catch {} };
  let accepted = false, closed = false, port, terminal, addon, observer, dataSubscription, frame;
  let visible = true, initialized = false, ready = false, ended = false, gap = false, exitPhase, exitCode, english = false;
  let terminalElement, statusElement, lastSize, writing = false, lastOutput = 0; const send = (message) => {
    if (closed || !port) return; try { port.postMessage(message); } catch { dispose(); } };

  const status = () => {
    if (!statusElement) return; let text = ended
      ? exitPhase === 'error' ? (english ? 'Process failed.' : '进程异常退出。') : (english ? 'Process exited.' : '进程已退出。')
      : ready ? (english ? 'Connected' : '已连接') : (english ? 'Connecting…' : '正在连接…');
    if (ended && Number.isInteger(exitCode)) text += ' (' + exitCode + ')';
    if (gap) text += english ? ' Output was lost; resize the terminal to refresh.' : ' 部分输出已丢失；请调整窗口大小刷新。'; statusElement.textContent = text; };
  const stdin = () => { if (terminal) safely(() => { terminal.options.disableStdin = !visible || !ready || ended; }); }; const dispose = () => {
    if (closed) return; closed = true; safely(() => window.removeEventListener('message', initialize));
    safely(() => window.removeEventListener('pagehide', dispose)); if (frame !== undefined) safely(() => window.cancelAnimationFrame(frame));
    frame = undefined; for (const cleanup of [() => observer?.disconnect(), () => dataSubscription?.dispose(), () => terminal?.dispose(),
      () => { if (port) port.onmessage = null; }, () => port?.close()]) safely(cleanup); };
  const fail = (code) => { send({ type: 'error', code }); dispose(); }; const size = () => {
    const cols = Math.min(1000, Math.floor(terminal.cols)), rows = Math.min(500, Math.floor(terminal.rows));
    return cols > 0 && rows > 0 ? { cols, rows } : null; };
  const fit = () => {
    frame = undefined; if (closed || !terminal || (initialized && !visible)) return; try {
      const rect = terminalElement.getBoundingClientRect(), positive = rect.width > 0 && rect.height > 0; if (positive) addon.fit();
      if (initialized && !positive) return; const next = size(); if (!next) return;
      if (terminal.cols !== next.cols || terminal.rows !== next.rows) terminal.resize(next.cols, next.rows);
      const changed = !lastSize || lastSize.cols !== next.cols || lastSize.rows !== next.rows;
      if (!initialized) { initialized = true; lastSize = next; send({ type: 'ready', ...next }); }
      else if (visible && changed) { lastSize = next; send({ type: 'resize', ...next }); }
    } catch { fail('TUI_FIT_FAILED'); } };
  const requestFit = () => {
    if (!closed && frame === undefined && (!initialized || visible)) frame = window.requestAnimationFrame(fit); };
  const input = (data) => {
    if (closed || !visible || !ready || ended || typeof data !== 'string') return; let part = '', bytes = 0; for (const character of data) {
      const point = character.codePointAt(0), count = point <= 127 ? 1 : point <= 2047 ? 2 : point <= 65535 ? 3 : 4;
      if (bytes + count > 65536) { send({ type: 'input', data: part }); part = ''; bytes = 0; }
      part += character; bytes += count; }
    if (part) send({ type: 'input', data: part }); };
  const updateStatus = () => { stdin(); status(); }; const handlers = {
    output(message) {
      if (writing || !Number.isSafeInteger(message.id) || message.id <= lastOutput || typeof message.data !== 'string') return; writing = true; try {
        terminal.write(message.data, () => {
          writing = false; if (closed) return; lastOutput = message.id; send({ type: 'ack', id: message.id }); });
      } catch { fail('TUI_OUTPUT_FAILED'); } },
    loss() { gap = true; safely(() => terminal.reset()); status(); },
    visible(message) { visible = message.value === true; stdin(); if (visible) requestFit(); }, ready() { ready = true; updateStatus(); },
    exit(message) {
      ended = true; exitPhase = message.phase === 'error' ? 'error' : 'exited'; exitCode = Number.isInteger(message.code) ? message.code : undefined;
      updateStatus(); },
    focus() { if (visible && ready && !ended) safely(() => terminal.focus()); }, resize() { if (visible) requestFit(); }, dispose, };
  const receive = (event) => {
    if (closed || !event.data || typeof event.data !== 'object' || typeof event.data.type !== 'string' || !Object.hasOwn(handlers, event.data.type)) return;
    handlers[event.data.type](event.data); };

  const initialize = (event) => {
    if (closed || accepted || !origin || origin === 'null' || event.source !== window.parent || event.origin !== origin
      || event.data?.type !== 'workspace-shell-terminal-init' || event.data.version !== 1 || !event.ports?.[0]) return;
    accepted = true; port = event.ports[0]; english = event.data.locale === 'en'; try {
      terminalElement = document.getElementById('terminal'); statusElement = document.getElementById('status');
      if (!terminalElement || !statusElement) throw new Error('Missing terminal elements'); terminal = new window.Terminal({
        cols: 80, rows: 24, disableStdin: true, scrollback: 5000, fontSize: 13,
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        theme: { background: '#10141c', foreground: '#e6e9ef', cursor: '#e6e9ef' }, });
      addon = new window.FitAddon.FitAddon(); terminal.loadAddon(addon); terminal.open(terminalElement);
      dataSubscription = terminal.onData(input); port.onmessage = receive; port.start();
      observer = new window.ResizeObserver(requestFit); observer.observe(terminalElement); status();
      const rect = terminalElement.getBoundingClientRect();
      // Hidden iframes can suspend rAF; report the positive initial grid without fitting.
      if (!(rect.width > 0 && rect.height > 0) && frame !== undefined) window.cancelAnimationFrame(frame); fit();
    } catch { fail('TUI_TERMINAL_INIT_FAILED'); } };
  window.addEventListener('message', initialize); window.addEventListener('pagehide', dispose); return Object.freeze({ dispose }); }

startTerminalDocument(window,document);
