import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import { tmpDb, type TmpDb } from '../../test/helpers.js';

let tmp: TmpDb | undefined;
afterEach(() => {
  tmp?.cleanup();
  tmp = undefined;
});

interface Outcome {
  created: number;
  duplicates: number;
  opened: number;
  errors: string[];
}

/** Starts the workers, waits until each holds its own connection, then opens the gate for all of them at once. */
async function raceWorkers(file: string, count: number, rounds: number, address: string, mode = 'record'): Promise<Outcome[]> {
  const gate = new Int32Array(new SharedArrayBuffer(4));
  const workers = Array.from(
    { length: count },
    () => new Worker(new URL('./race.worker.mjs', import.meta.url), { workerData: { file, rounds, address, mode, start: gate.buffer } }),
  );
  const outcomes = workers.map(
    (w) =>
      new Promise<Outcome>((resolve, reject) => {
        w.on('error', reject);
        w.on('message', (m: unknown) => {
          if (m !== 'ready') resolve(m as Outcome);
        });
      }),
  );
  await Promise.all(workers.map((w) => new Promise((resolve) => w.once('message', resolve))));
  Atomics.store(gate, 0, 1);
  Atomics.notify(gate, 0);
  return Promise.all(outcomes);
}

describe('two connections writing at once', () => {
  it('one thread, one message per provider id and one open item per reference', async () => {
    tmp = tmpDb();
    const rounds = 60;
    const [a, b] = await raceWorkers(tmp.file, 2, rounds, '+16025550142');
    expect(a!.errors).toEqual([]);
    expect(b!.errors).toEqual([]);

    const count = (sql: string) => tmp!.db.prepare(sql).pluck().get() as number;
    // every provider id is stored once; the other worker's copy of it was a duplicate
    expect(count("SELECT COUNT(*) FROM conversations WHERE kind = 'patient'")).toBe(1);
    expect(count('SELECT COUNT(*) FROM conversation_messages')).toBe(rounds);
    expect(a!.created + b!.created).toBe(1);
    expect(a!.duplicates + b!.duplicates).toBe(rounds);
    expect(count("SELECT COUNT(*) FROM conversation_events e JOIN conversations c ON c.id = e.conversation_id WHERE c.kind = 'patient' AND e.type = 'created'")).toBe(1);
    // every source reference opened exactly one item
    expect(count("SELECT COUNT(*) FROM conversations WHERE kind = 'operations'")).toBe(rounds);
    expect(a!.opened + b!.opened).toBe(rounds);
  });

  it('two workers opening the same address 30 times each make one thread and one created event', async () => {
    tmp = tmpDb();
    const [a, b] = await raceWorkers(tmp.file, 2, 30, '+14805550143', 'open');
    expect(a!.errors).toEqual([]);
    expect(b!.errors).toEqual([]);

    const count = (sql: string) => tmp!.db.prepare(sql).pluck().get() as number;
    expect(count("SELECT COUNT(*) FROM conversations WHERE kind = 'patient'")).toBe(1);
    expect(a!.created + b!.created).toBe(1);
    expect(count("SELECT COUNT(*) FROM conversation_events WHERE type = 'created'")).toBe(1);
    expect(count('SELECT COUNT(*) FROM conversation_messages')).toBe(0);
  });
});
