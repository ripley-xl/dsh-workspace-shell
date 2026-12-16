// Local jobs for /api routes whose work cannot finish inside one request.
//
// DSH Desktop drains in-flight /api requests before it installs an update,
// with a hard budget of ten seconds. A route whose handler waits on another
// window, a subprocess or an SSH channel therefore blocks the whole update.
// Routes like that answer with `202 + { ok: true, job: { id } }` immediately
// and keep running here; the client reads the outcome back through the fast
// `job/get` route and can abandon a job through `job/cancel`.
//
// A job is process-local state by design: it survives the request that started
// it, dies with the plugin that owns it, and never holds an HTTP connection.

import { randomUUID } from 'node:crypto';

const DEFAULT_MAX_JOBS = 64;
const DEFAULT_RETENTION_MS = 120_000;

/**
 * @param {object} options
 * @param {(cause: unknown) => string} options.codeOf Maps a runner failure to
 *   the safe error code the client will see. Each package passes its own.
 * @param {number} options.maxJobs Live jobs allowed at once; a full store
 *   refuses new work instead of growing without bound.
 * @param {number} options.retentionMs How long a settled job stays readable,
 *   so a slow poller still finds its outcome.
 */
export function createJobStore({ codeOf, maxJobs = DEFAULT_MAX_JOBS, retentionMs = DEFAULT_RETENTION_MS, now = Date.now } = {}) {
  if (typeof codeOf !== 'function') throw new TypeError('createJobStore requires a codeOf(cause) mapper.');
  if (!Number.isInteger(maxJobs) || maxJobs < 1 || !Number.isInteger(retentionMs) || retentionMs < 1) {
    throw new TypeError('createJobStore requires positive integer limits.');
  }
  const jobs = new Map();
  let disposed = false;

  const sweep = () => {
    const cutoff = now() - retentionMs;
    for (const [id, job] of jobs) {
      if (job.phase !== 'running' && job.settledAt <= cutoff) jobs.delete(id);
    }
  };

  const settle = (job, patch) => {
    Object.assign(job, patch, { settledAt: now() });
    sweep();
  };

  return Object.freeze({
    /**
     * Starts a job and returns its id. The runner receives the job's own
     * signal; nothing the caller passes can abort the start itself.
     */
    start(kind, run) {
      if (disposed) throw Object.assign(new Error('WORKSPACE_JOB_DISPOSED'), { code: 'WORKSPACE_JOB_DISPOSED', safe: true });
      if (typeof kind !== 'string' || !kind || typeof run !== 'function') {
        throw Object.assign(new Error('WORKSPACE_JOB_INVALID_INPUT'), { code: 'WORKSPACE_JOB_INVALID_INPUT', safe: true });
      }
      sweep();
      let running = 0;
      for (const job of jobs.values()) if (job.phase === 'running') running += 1;
      if (running >= maxJobs) {
        throw Object.assign(new Error('WORKSPACE_JOB_LIMIT'), { code: 'WORKSPACE_JOB_LIMIT', safe: true });
      }
      const id = randomUUID().replaceAll('-', '');
      const controller = new AbortController();
      const job = { id, kind, phase: 'running', result: null, error: null, progress: null, settledAt: 0, controller };
      jobs.set(id, job);
      const report = (progress) => {
        if (job.phase !== 'running' || !progress || typeof progress !== 'object' || Array.isArray(progress)) return;
        job.progress = { ...progress };
      };
      Promise.resolve().then(() => run(controller.signal, report)).then(
        (result) => settle(job, { phase: 'done', result: result ?? null }),
        (cause) => settle(job, { phase: 'failed', error: { code: codeOf(cause) } }),
      );
      return id;
    },

    /** The readable state of one job, or null when its retention has passed. */
    get(id) {
      const job = typeof id === 'string' && jobs.get(id);
      if (!job) return null;
      return {
        id: job.id, kind: job.kind, phase: job.phase,
        ...(job.phase === 'running' && job.progress ? { progress: job.progress } : {}),
        ...(job.phase === 'done' ? { result: job.result } : {}),
        ...(job.phase === 'failed' ? { error: job.error } : {}),
      };
    },

    /** Aborts a running job; returns whether one was still running. */
    cancel(id) {
      const job = typeof id === 'string' && jobs.get(id);
      if (!job || job.phase !== 'running') return false;
      job.controller.abort();
      return true;
    },

    /** Aborts everything; used when the plugin that owns the store goes away. */
    dispose() {
      disposed = true;
      for (const job of jobs.values()) if (job.phase === 'running') job.controller.abort();
      jobs.clear();
    },
  });
}
