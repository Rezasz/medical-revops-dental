import { describe, expect, it } from 'vitest';
import { stopAppJobs } from './shutdown.js';

describe('stopping the app jobs at shutdown', () => {
  it('a job whose stop fails is logged by its class only, and every other job still stops, last started first', async () => {
    const stopped: string[] = [];
    const errors: unknown[][] = [];
    const log = { error: (...args: unknown[]) => void errors.push(args) };
    const jobs = [
      { stop: async () => void stopped.push('first') },
      {
        stop: async () => {
          stopped.push('second');
          throw new TypeError('a message that may carry a patient detail');
        },
      },
      { stop: () => void stopped.push('third') },
    ];

    await expect(stopAppJobs(jobs, log)).resolves.toBeUndefined();
    expect(stopped).toEqual(['third', 'second', 'first']);
    expect(errors).toEqual([[{ job: 1, err: 'TypeError' }, 'app job stop failed']]);
  });
});
