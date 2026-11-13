import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PRACTICE_TIME_ZONE, type DemoNotice } from '../../contracts.js';
import { zonedInstant } from '../../lib/time.js';
import { openHistoryRig, plannedHistory, SEED, type HistoryRig, type Planned } from '../../../test/history-rig.js';
import { demoNotice } from './notice.js';
import { generateHistory } from './run.js';

// demoNotice (FD-78): what "Includes demo history" counts in a range. The expected counts come from the plan's actions:
// a conversation is created at the first action that opens its thread, a call starts at its row's `started_at`.

const DAYS = 28;
const day = (d: string): Date => zonedInstant(d, '00:00', PRACTICE_TIME_ZONE);

let rig: HistoryRig;
beforeAll(async () => {
  rig = await openHistoryRig();
});
afterAll(async () => {
  await rig.close();
});

// The run is made in a hook, so that the test is not one 28-day run slower than the 7.5 s a new test may take under load
let f: ReturnType<HistoryRig['fresh']>;
let planned: Planned;
let beforeNotice: DemoNotice | null;
let viewState: string;
beforeAll(async () => {
  f = rig.fresh();
  const { db } = f.deps;
  // Before any history, and with a live conversation in range: nothing flagged, so null
  db.prepare(`INSERT INTO conversations (kind, channel, address, last_activity_at, created_at, updated_at) VALUES ('patient', 'sms', '+16025550199', ?, ?, ?)`).run(
    '2026-10-20T17:00:00.000Z',
    '2026-10-20T17:00:00.000Z',
    '2026-10-20T17:00:00.000Z',
  );
  beforeNotice = demoNotice(db, day('2026-10-13'), day('2026-11-10'));
  viewState = (await generateHistory(f.deps, { seed: SEED, days: DAYS, actor: { kind: 'system' } })).state;
  planned = await plannedHistory(f.deps, DAYS);
}, 90_000);
afterAll(async () => {
  await f?.cleanup();
});

describe('demo notice', () => {
  it('counts in range; null without', () => {
    {
      const { db } = f.deps;
      expect(beforeNotice).toBeNull();
      expect(viewState).toBe('done');
      const { actions, threadOf } = planned;
      const created = new Map<string, Date>();
      for (const a of actions) {
        const key = threadOf.get(a.episode);
        if ((a.kind === 'open' || a.kind === 'inbound') && key !== undefined && !created.has(key)) created.set(key, a.at);
      }
      const started = actions.flatMap((a) => (a.kind === 'row' && a.table === 'calls' ? [new Date(a.values.started_at as string)] : []));
      const within = (from: Date, to: Date): { conversations: number; calls: number } => ({
        conversations: [...created.values()].filter((t) => t >= from && t < to).length,
        calls: started.filter((t) => t >= from && t < to).length,
      });

      // The whole window, a week of it, and a single day: the counts of the plan, with the range's own days
      const ranges: [string, string][] = [
        ['2026-10-13', '2026-11-10'],
        ['2026-10-20', '2026-10-27'],
        ['2026-11-02', '2026-11-03'],
      ];
      for (const [a, b] of ranges) {
        const want = within(day(a), day(b));
        expect(want.conversations, `${a}`).toBeGreaterThan(0);
        expect(want.calls, `${a}`).toBeGreaterThan(0);
        // the notice names the last day inside the range (the end is not included)
        const last = new Date(day(b).getTime() - 86_400_000).toISOString().slice(0, 10);
        expect(demoNotice(db, day(a), day(b)), `${a}`).toEqual({ from: a, to: last, ...want });
      }
      // The live thread of the 20th is not counted: the week holds it, the plan does not
      expect(demoNotice(db, day('2026-10-20'), day('2026-10-21'))!.conversations).toBe(within(day('2026-10-20'), day('2026-10-21')).conversations);

      // Ranges outside the window hold nothing flagged
      expect(demoNotice(db, day('2026-08-01'), day('2026-09-01'))).toBeNull();
      expect(demoNotice(db, day('2026-11-10'), day('2026-11-20'))).toBeNull();
      // The end is not included: a range that stops where history begins is empty
      expect(demoNotice(db, day('2026-10-01'), day('2026-10-13'))).toBeNull();
    }
  });
});
