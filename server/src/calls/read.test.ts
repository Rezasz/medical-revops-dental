import { afterEach, describe, expect, it } from 'vitest';
import { makeDeps, type TmpDb } from '../../test/helpers.js';
import { PRACTICE_TIME_ZONE } from '../contracts.js';
import { openPatientConversation } from '../conversations/core.js';
import type { Db } from '../db/core.js';
import { zonedInstant } from '../lib/time.js';
import { DEFAULT_PRACTICE_PROFILE } from '../practice/profile.js';
import { callStats } from './read.js';

let tmp: TmpDb | undefined;
afterEach(() => {
  tmp?.cleanup();
  tmp = undefined;
});

let seq = 0;
function call(db: Db, o: { at: string; direction?: string; handled_by?: string | null; outcome?: string | null; after_hours?: number }): void {
  seq += 1;
  const conv = openPatientConversation(db, { channel: 'voice', address: `+160255501${String(seq).padStart(2, '0')}` }, { kind: 'system' }).conversation;
  db.prepare(
    `INSERT INTO calls (provider_call_id, conversation_id, direction, after_hours, state, handled_by, outcome, message_floor, event_floor, turn_floor, started_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'ended', ?, ?, 0, 0, 0, ?, ?, ?)`,
  ).run(`call_stats_${seq}`, conv.id, o.direction ?? 'inbound', o.after_hours ?? 0, o.handled_by ?? null, o.outcome ?? null, o.at, o.at, o.at);
}

describe('callStats', () => {
  it("the day's stats count calls by kind, outcome and practice hour", () => {
    const made = makeDeps();
    tmp = made.tmp;
    const db = made.tmp.db;
    const at = (time: string, day = '2026-11-10') => zonedInstant(day, time, PRACTICE_TIME_ZONE).toISOString();
    call(db, { at: at('09:05'), handled_by: 'agent', outcome: 'booked' });
    call(db, { at: at('09:40'), handled_by: 'agent', outcome: 'new_patient_booked' });
    call(db, { at: at('13:10'), handled_by: 'staff', outcome: 'answered' });
    call(db, { at: at('20:30'), handled_by: 'agent', outcome: 'urgent_handoff', after_hours: 1 });
    call(db, { at: at('21:00'), handled_by: null, outcome: 'missed', after_hours: 1 });
    call(db, { at: at('11:00'), direction: 'outbound', handled_by: 'agent', outcome: 'voicemail' });
    // The day before and the day after (practice time) are not the day's.
    call(db, { at: at('23:59', '2026-11-09'), handled_by: 'agent', outcome: 'booked' });
    call(db, { at: at('00:00', '2026-11-11'), handled_by: 'agent', outcome: 'booked' });

    const s = callStats(db, { from: '2026-11-10', to: '2026-11-10' }, DEFAULT_PRACTICE_PROFILE);
    expect(s).toMatchObject({ calls: 6, inbound: 5, outbound: 1, agent_answered: 3, staff_answered: 1, agent_pct: 60, booked: 2, new_patients: 1, moved: 0, urgent: 1, missed: 1, voicemails: 1, after_hours: 2 });
    expect(s.by_outcome).toMatchObject({ booked: 1, new_patient_booked: 1, answered: 1, urgent_handoff: 1, missed: 1, voicemail: 1, no_answer: 0 });
    expect(s.by_hour[9]).toBe(2);
    expect(s.by_hour[20]).toBe(1);
    expect(s.by_hour.reduce((a, b) => a + b, 0)).toBe(6);
    expect(callStats(db, { from: '2026-11-12', to: '2026-11-12' }, DEFAULT_PRACTICE_PROFILE)).toMatchObject({ calls: 0, agent_pct: null });
  });
});
