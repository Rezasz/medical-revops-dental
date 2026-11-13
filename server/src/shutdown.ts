import type { Logger } from './deps.js';
import type { AppJob } from './jobs.js';

/**
 * Stops the app's jobs (jobs.ts) last-started-first, each awaited, so the database outlives every round in flight.
 * A stop that throws or rejects is logged and passed: the jobs started before it still stop, and main.ts still closes
 * the server and the database after them.
 */
export async function stopAppJobs(jobs: readonly AppJob[], log: Pick<Logger, 'error'>): Promise<void> {
  for (const [i, job] of [...jobs.entries()].reverse()) {
    try {
      await job.stop();
    } catch (err) {
      // The job's place in APP_JOBS and the error's class only: a message may carry a patient's detail.
      log.error({ job: i, err: err instanceof Error ? err.name : typeof err }, 'app job stop failed');
    }
  }
}
