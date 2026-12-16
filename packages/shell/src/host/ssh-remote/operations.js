// Server-owned remote operations.
//
// A multi-step remote change — sync, restart, stop, cleanup — must not live
// and die with the HTTP request that started it: a closed panel or a dropped
// web socket would otherwise leave the remote host halfway through a state
// change (a Host signalled but never respawned, a patch file replaced but
// never validated). It also must not race a second copy of itself: two syncs
// interleave their backups and moves on the same files.
//
// The guard owns the operation instead: one slot per host, an operation signal
// that only service shutdown aborts, and HOST_BUSY for the caller that
// arrives while the slot is taken.

import { SshRemoteError } from './ssh/errors.js';

const OPERATION_KINDS = new Set(['sync', 'restart', 'stop', 'cleanup']);

/**
 * Serializes the multi-step remote operations of one SSH host.
 *
 * `run` is the only entry point callers need: it takes the host slot, hands
 * the operation its own signal and always releases the slot again.
 */
export class OperationGuard {
  constructor({ onEvent = null } = {}) {
    this.running = new Map();
    this.owners = new Map();
    this.onEvent = typeof onEvent === 'function' ? onEvent : null;
  }

  /** The kind of the operation currently running on a host, or null. */
  runningOperation(hostId) {
    return this.running.get(hostId)?.kind ?? null;
  }

  /** Takes a host's operation slot or throws HOST_BUSY. Never blocks. */
  begin(hostId, kind) {
    if (!OPERATION_KINDS.has(kind)) {
      throw new SshRemoteError('INVALID_REQUEST', `Unknown operation kind: ${String(kind)}`);
    }
    const current = this.running.get(hostId);
    if (current) {
      throw new SshRemoteError('HOST_BUSY', `A ${current.kind} operation is already running for this SSH host.`, {
        details: { operationKind: current.kind },
      });
    }
    const controller = new AbortController();
    this.running.set(hostId, { kind, startedAt: new Date().toISOString() });
    this.owners.set(hostId, controller);
    this.onEvent?.({ hostId, kind, phase: 'running', startedAt: this.running.get(hostId).startedAt });
    return controller;
  }

  finish(hostId, phase = 'done', cause = null) {
    const entry = this.running.get(hostId);
    if (!entry) return;
    this.running.delete(hostId);
    this.owners.delete(hostId);
    this.onEvent?.({
      hostId,
      kind: entry.kind,
      phase,
      ...cause ? { error: { code: typeof cause?.code === 'string' ? cause.code : 'REMOTE_OPERATION_FAILED' } } : {},
    });
  }

  /**
   * Runs one operation under the guard. The task receives the operation's own
   * signal: nothing the caller passes can abort a change halfway through, and
   * the slot is always released, whatever the outcome.
   */
  async run(hostId, kind, task) {
    const controller = this.begin(hostId, kind);
    try {
      const result = await task(controller.signal);
      this.finish(hostId, 'done');
      return result;
    } catch (cause) {
      this.finish(hostId, 'failed', cause);
      throw cause;
    }
  }

  /** Aborts every in-flight operation; used on service shutdown. */
  abortAll() {
    for (const controller of this.owners.values()) controller.abort();
    this.running.clear();
    this.owners.clear();
  }

  close() {
    this.abortAll();
    this.onEvent = null;
  }
}
