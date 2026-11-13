import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addCrmPatient, freezeClock, makeDeps, seedAgent, type TestDeps } from '../../test/helpers.js';
import { getConversation, listMessages } from '../conversations/core.js';
import { createTeam } from '../conversations/teams.js';
import { storeReviewPage } from './store.js';
import { askForSuggestions, FOLLOW_UP_NOTE, openFollowUp, suggestPatients } from './suggest.js';

let restore: () => void;
let deps: TestDeps;
beforeEach(() => {
  restore = freezeClock('2026-11-10T17:00:00.000Z');
  deps = makeDeps().deps;
  createTeam(deps.db, { key: 'front_office', name: 'Front Office' });
});
afterEach(() => restore());

/** A mirror patient with a name and birth date, and one appointment per [date, status]. */
function patient(id: string, first: string, last: string, dob: string, visits: [string, string][]): void {
  addCrmPatient(deps.db, { id, first_name: first });
  deps.db.prepare('UPDATE crm_patients SET last_name = ?, date_of_birth = ? WHERE id = ?').run(last, dob, id);
  for (const [i, [date, status]] of visits.entries()) {
    deps.db
      .prepare(
        `INSERT INTO crm_appointments (id, patient_id, provider_id, date, start, end, type, procedures, status, booked_by, pms_updated_at, synced_at)
         VALUES (?, ?, 'prov_1', ?, '09:00', '10:00', 'hygiene', '[]', ?, 'staff', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      )
      .run(`${id}_a${i}`, id, date, status);
  }
}

/** A review in the mirror, posted at 10:00 practice time on 2026-11-09. */
function review(author: string, rating = 2): number {
  const n = deps.db.prepare('SELECT COUNT(*) FROM reviews').pluck().get() as number;
  const { added } = storeReviewPage(
    deps.db,
    [{ id: `rv_${n + 1}`, seq: n + 1, platform: 'google', author, rating, body: 'Long wait.', posted_at: '2026-11-09T17:00:00.000Z', reply: null }],
    n + 1,
  );
  return added[0] as number;
}

const ids = (s: { patient_id: string }[]) => s.map((x) => x.patient_id);

describe('who might this be', () => {
  it('at most 3, by first name, initial and a completed visit in 90 days; minors left out', () => {
    patient('p_rowe', 'Jen', 'Rowe', '1990-04-01', [['2026-11-05', 'completed']]);
    patient('p_ruiz', 'Jén', 'Ruiz', '1985-02-02', [['2026-10-01', 'completed'], ['2026-06-01', 'completed']]);
    patient('p_sched', 'Jen', 'Rask', '1980-01-01', [['2026-11-01', 'scheduled']]);
    patient('p_minor', 'Jen', 'Reyes', '2010-01-01', [['2026-11-01', 'completed']]);
    patient('p_moss', 'Jen', 'Moss', '1980-01-01', [['2026-11-01', 'completed']]);
    patient('p_jenny', 'Jenny', 'Rowe', '1980-01-01', [['2026-11-01', 'completed']]);
    patient('p_old', 'Jen', 'Rook', '1980-01-01', [['2026-08-01', 'completed']]);
    patient('p_after', 'Jen', 'Rio', '1980-01-01', [['2026-11-10', 'completed']]);
    patient('p_18', 'Jen', 'Reed', '2008-11-09', [['2026-09-01', 'completed']]);
    const jen = review('Jen R.');
    expect(suggestPatients(deps.db, jen)).toEqual([
      { patient_id: 'p_rowe', name: 'Jen Rowe', last_visit: '2026-11-05' },
      { patient_id: 'p_ruiz', name: 'Jén Ruiz', last_visit: '2026-10-01' },
      { patient_id: 'p_18', name: 'Jen Reed', last_visit: '2026-09-01' },
    ]);
    // Without the dot the initial still counts; the 90 days run up to the review's practice date.
    expect(ids(suggestPatients(deps.db, review('jen r')))).toEqual(['p_rowe', 'p_ruiz', 'p_18']);
    // A last name in full is no initial: the first name alone.
    expect(ids(suggestPatients(deps.db, review('Jen Rowe')))).toEqual(['p_rowe', 'p_moss', 'p_ruiz']);

    // The window is the 90 days up to the review's practice date (2026-11-09): 2026-08-11 is in, 2026-08-10 is out.
    patient('p_kane', 'Ada', 'Kane', '1980-01-01', [['2026-08-11', 'completed']]);
    patient('p_kirk', 'Ada', 'Kirk', '1980-01-01', [['2026-08-10', 'completed'], ['2025-12-01', 'completed']]);
    expect(ids(suggestPatients(deps.db, review('Ada K.')))).toEqual(['p_kane']);

    // A display name with no initial: the first name alone, nearest visit first, then id; never more than 3.
    for (const id of ['p_m4', 'p_m2', 'p_m3', 'p_m1']) patient(id, 'Max', 'Vale', '1970-01-01', [['2026-10-20', 'completed']]);
    patient('p_m0', 'Max', 'Quill', '1970-01-01', [['2026-10-21', 'completed']]);
    expect(ids(suggestPatients(deps.db, review('Max')))).toEqual(['p_m0', 'p_m1', 'p_m2']);
    // Nothing is stored by asking.
    expect(deps.db.prepare('SELECT COUNT(*) FROM review_links').pluck().get()).toBe(0);
  });

  it('no greet name, no suggestions', () => {
    patient('p_rowe', 'Jen', 'Rowe', '1990-04-01', [['2026-11-05', 'completed']]);
    const staff = seedAgent(deps.db, { first_name: 'Odo', last_name: 'Quarry' });
    for (const author of ['J.', '5 Star Fan', 'A Google User']) {
      const id = review(author);
      expect(suggestPatients(deps.db, id)).toEqual([]);
    }
    const id = review('Jen R.');
    expect(askForSuggestions(deps.db, id, { kind: 'staff', id: staff.id })).toHaveLength(1);
    expect(askForSuggestions(deps.db, review('J.'), { kind: 'staff', id: staff.id })).toEqual([]);
    expect(deps.db.prepare("SELECT detail FROM audit_log WHERE action = 'review.suggest' ORDER BY id").pluck().all()).toEqual([
      JSON.stringify({ review: id, count: 1 }),
      JSON.stringify({ review: id + 1, count: 0 }),
    ]);
    expect(deps.db.prepare('SELECT COUNT(*) FROM review_links').pluck().get()).toBe(0);
    expect(JSON.stringify(deps.db.prepare('SELECT * FROM audit_log').all())).not.toMatch(/Rowe|p_rowe/);
  });

  it('follow-up opens one item, links only the pick, and sends nothing', () => {
    patient('p_rowe', 'Jen', 'Rowe', '1990-04-01', [['2026-11-05', 'completed']]);
    const staff = seedAgent(deps.db, { first_name: 'Odo', last_name: 'Quarry' });
    const me = { kind: 'staff' as const, id: staff.id };
    const a = review('Jen R.', 2);
    const b = review('Max', 1);
    askForSuggestions(deps.db, a, me);

    // No pick: an item and its note, no link.
    const itemB = openFollowUp(deps.db, b, null, me);
    expect(getConversation(deps.db, itemB)).toMatchObject({
      kind: 'operations',
      ops_type: 'review_followup',
      ops_ref: `review_followup:${b}`,
      title: 'Private follow-up · 1★ Google review',
      priority: 'high',
      patient_id: null,
    });
    expect(deps.db.prepare('SELECT COUNT(*) FROM review_links').pluck().get()).toBe(0);

    // A pick links that review only, to that patient only; a second open is the same item.
    const itemA = openFollowUp(deps.db, a, 'p_rowe', me);
    expect(openFollowUp(deps.db, a, null, me)).toBe(itemA);
    expect(getConversation(deps.db, itemA)).toMatchObject({ patient_id: 'p_rowe', payload: { review_id: a } });
    expect(deps.db.prepare('SELECT review_id, patient_id, linked_by FROM review_links').all()).toEqual([{ review_id: a, patient_id: 'p_rowe', linked_by: staff.id }]);
    expect(() => openFollowUp(deps.db, b, 'p_nobody', me)).toThrow('unknown_patient');

    // One note each, and nothing outbound anywhere.
    // The note's words are pinned here, not read back from the constant (FD-70 m1).
    const NOTE = "Reach out by phone or from the patient's thread. Never discuss this review publicly.";
    expect(FOLLOW_UP_NOTE).toBe(NOTE);
    expect(listMessages(deps.db, itemA).map((m) => [m.kind, m.body])).toEqual([['note', NOTE]]);
    expect(deps.db.prepare("SELECT COUNT(*) FROM conversation_messages WHERE direction != 'internal'").pluck().get()).toBe(0);
    expect(deps.waSender.sent).toEqual([]);
    expect(deps.notifier.sent).toEqual([]);
    expect(deps.db.prepare("SELECT action, detail FROM audit_log WHERE action LIKE 'review.%' AND action != 'review.suggest' ORDER BY id").all()).toEqual([
      { action: 'review.follow_up', detail: JSON.stringify({ review: b, conversation: itemB }) },
      { action: 'review.follow_up', detail: JSON.stringify({ review: a, conversation: itemA }) },
      { action: 'review.link', detail: JSON.stringify({ review: a, patient: 'p_rowe' }) },
    ]);
  });
});
