// The one place that turns values into remote shell text.
//
// Every manager module that reaches a remote machine through `channel.exec`
// builds its command from these helpers, so quoting and PATH handling cannot
// drift between the files that start, restart, inspect or sync a Host.

/** Single-quotes a value for `sh -c`; the result contains no unquoted text. */
export function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

/** True when the value could smuggle a shell newline or NUL; refuse it. */
export function safeRemoteText(value) {
  return typeof value === 'string' && !/[\0\r\n]/u.test(value);
}

/**
 * The directory that holds an absolute interpreter path, or null.
 *
 * A Host started through `ssh` inherits the sshd non-login PATH, which on
 * machines whose Node comes from nvm has no `node`, `pnpm` or `dsh`. nvm keeps
 * all three in the same bin directory as the interpreter, so that directory is
 * enough to make the Host's own plugin manager able to spawn pnpm.
 */
export function interpreterBinDirectory(interpreter) {
  if (typeof interpreter !== 'string' || !interpreter.startsWith('/') || interpreter.includes('\0')) return null;
  const end = interpreter.lastIndexOf('/');
  if (end <= 0) return null;
  return interpreter.slice(0, end);
}

/** `PATH=<bin>:$PATH;` prefix for a command that needs nvm's node and pnpm. */
export function searchPathPrefix(binDirectory) {
  const usable = typeof binDirectory === 'string' && binDirectory.startsWith('/')
    && !/[\0\r\n]/u.test(binDirectory);
  return usable ? `PATH=${shellQuote(binDirectory)}:"$PATH"; export PATH; ` : '';
}

/** Resolves the remote `$HOME` once, so SFTP paths can be absolute. */
export async function resolveRemoteHome(channel, { signal } = {}) {
  const reply = await channel.exec({ command: 'sh', args: ['-c', 'printf %s "$HOME"'], signal });
  const home = String(reply?.stdout ?? '').trim();
  if (reply?.code !== 0 || !home.startsWith('/')) return null;
  return home;
}
