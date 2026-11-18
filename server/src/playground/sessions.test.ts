import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { seedAgent, tmpDb, type TmpDb } from '../../test/helpers.js';
import { findCrmPatientsByAddress } from '../crm/read.js';
import { applyFull } from '../crm/store.js';
import type { Patient } from '../integrations/contracts/pms.js';
import { setClockForTests } from '../lib/clock.js';
import type { TurnResult, TurnStep } from '../contracts.js';
import { addMessage, addTurn, createSession, pauseSession, playerConversation, subjectFor } from './sessions.js';

// Invented people only.
function invented(id: string, over: Partial<Patient> = {}): Patient {
  return {
    id,
    first_name: 'Tessa',
    last_name: 'Testwell',
    date_of_birth: '1980-01-02',
    phone: null,
    email: null,
    household_id: null,
    preferred_channel: 'sms',
    preferred_language: 'en',
    contact_prefs: { sms: true, email: true, phone: true },
    insurance: null,
    recall_type: null,
    recall_due: null,
    last_visit: null,
    medical_alert: false,
    status: 'active',
    created_at: '2024-01-01T10:00:00.000Z',
    updated_at: '2024-01-01T10:00:00.000Z',
    ...over,
  };
}

const T0 = Date.parse('2026-11-10T17:00:00.000Z');
let t: TmpDb;
beforeEach(() => {
  setClockForTests(() => T0);
  t = tmpDb();
  applyFull(t.db, {
    head: 1,
    providers: [],
    patients: [
      invented('pat_a', { phone: '(602) 555-0142', email: 'Tessa.T@Example.com' }),
      invented('pat_b', { first_name: 'Orrin', phone: null, email: null }),
    ],
    appointments: [],
    plans: [],
    balances: [],
    range: { from: '2020-01-01', to: '2030-01-01' },
  });
});
afterEach(() => {
  t.cleanup();
  setClockForTests(null);
});

describe('playground sessions', () => {
  it("the subject is built from the stored session: id −session id; a chosen patient verified and linked; a new number unknown; the session's assistant state", () => {
    const staff = seedAgent(t.db);
    const chosen = createSession(t.db, { staffId: staff.id, channel: 'sms', patient_id: 'pat_a', scenario_key: null }, 0);
    if (!('session' in chosen)) throw new Error('expected a session');
    const s = chosen.session;
    addMessage(t.db, s.id, { direction: 'in', body: 'Hello there', turn_id: null });
    addMessage(t.db, s.id, { direction: 'out', body: 'Hi, how can we help?', turn_id: 7 });

    const subject = subjectFor(t.db, s.id, ['Can I book?']);
    expect(subject.input).toEqual(['Can I book?']);
    expect(subject.conversation).toMatchObject({
      id: -s.id,
      kind: 'patient',
      status: 'open',
      channel: 'sms',
      address: '+16025550142',
      patient_id: 'pat_a',
      identity: 'verified',
      assistant: 'on',
      assistant_paused_until: null,
      team_id: null,
      assignee_id: null,
      payload: {},
      priority: 'normal',
      created_at: s.created_at,
      updated_at: s.updated_at,
    });
    expect(subject.history.map((m) => [m.conversation_id, m.direction, m.author_kind, m.kind, m.body])).toEqual([
      [-s.id, 'in', 'patient', 'message', 'Hello there'],
      [-s.id, 'out', 'assistant', 'message', 'Hi, how can we help?'],
    ]);

    // The pause the engine reported stays until Start over: no time, so it never runs out.
    pauseSession(t.db, s.id);
    expect(subjectFor(t.db, s.id, ['x']).conversation).toMatchObject({ assistant: 'paused', assistant_paused_until: null, identity: 'verified' });

    // Email: the mirror's email; website chat: a visitor id of the session's own.
    const email = createSession(t.db, { staffId: staff.id, channel: 'email', patient_id: 'pat_a', scenario_key: null }, 0);
    if (!('session' in email)) throw new Error('expected a session');
    expect(subjectFor(t.db, email.session.id, ['x']).conversation.address).toBe('tessa.t@example.com');
    const chat = createSession(t.db, { staffId: null, channel: 'webchat', patient_id: 'pat_a', scenario_key: null }, 0);
    if (!('session' in chat)) throw new Error('expected a session');
    expect(subjectFor(t.db, chat.session.id, ['x']).conversation).toMatchObject({ address: `pg-${chat.session.id}`, identity: 'verified', patient_id: 'pat_a' });

    // A new number: on file nowhere (seed 142 draws the invented patient's number first, so it draws again), unknown.
    const fresh = createSession(t.db, { staffId: null, channel: 'sms', patient_id: null, scenario_key: null }, 142);
    if (!('session' in fresh)) throw new Error('expected a session');
    const unknown = subjectFor(t.db, fresh.session.id, ['x']).conversation;
    expect(unknown).toMatchObject({ id: -fresh.session.id, patient_id: null, identity: 'unknown', assistant: 'on' });
    expect(unknown.address).toMatch(/^\+1602555\d{4}$/);
    expect(unknown.address).not.toBe('+16025550142');
    expect(findCrmPatientsByAddress(t.db, 'sms', unknown.address ?? '')).toEqual([]);
    const freshMail = createSession(t.db, { staffId: null, channel: 'email', patient_id: null, scenario_key: null }, 5);
    if (!('session' in freshMail)) throw new Error('expected a session');
    expect(subjectFor(t.db, freshMail.session.id, ['x']).conversation).toMatchObject({ address: 'new.0005@example.com', identity: 'unknown' });

    // The row for any negative id, and the refusals.
    expect(playerConversation(t.db, { id: -99, channel: 'voice', patient_id: 'pat_a' }, 0)).toMatchObject({ id: -99, address: '+16025550142', identity: 'verified' });
    expect(playerConversation(t.db, { id: -99, channel: 'sms', patient_id: 'pat_missing' }, 0)).toEqual({ error: 'unknown_patient' });
    expect(playerConversation(t.db, { id: -99, channel: 'email', patient_id: 'pat_b' }, 0)).toEqual({ error: 'no_address' });
    expect(createSession(t.db, { staffId: null, channel: 'whatsapp', patient_id: 'pat_b', scenario_key: null }, 0)).toEqual({ error: 'no_address' });
    // A refused session leaves no row behind.
    expect(t.db.prepare('SELECT count(*) FROM playground_sessions').pluck().get()).toBe(5);
  });

  it("the subject holds the latest turn's offer, if any", () => {
    let ms = T0;
    setClockForTests(() => ms);
    const made = createSession(t.db, { staffId: null, channel: 'sms', patient_id: 'pat_a', scenario_key: null }, 0);
    const other = createSession(t.db, { staffId: null, channel: 'sms', patient_id: 'pat_a', scenario_key: null }, 0);
    if (!('session' in made) || !('session' in other)) throw new Error('expected a session');
    const id = made.session.id;
    const slots = (...labels: string[]) => labels.map((label, i) => ({ slot_id: `slot_${label}_${i}`, label }));
    const find = (options: { slot_id: string; label: string }[], ok = true): TurnStep => ({
      at_ms: 1,
      kind: 'action',
      detail: { name: 'find_slots', dry_run: true, args: { type: 'prophy' }, result: ok ? { ok: true, value: { options } } : { ok: false, error: 'unavailable' }, ms: 1 },
    });
    const reply: TurnStep = { at_ms: 2, kind: 'reply', detail: { text: 'Which works for you?', source: 'model' } };
    const store = (sessionId: number, steps: TurnStep[]): string => {
      ms += 60_000;
      const r: TurnResult = { turn_id: 0, outcome: 'replied', reply: null, steps, tokens_in: null, tokens_out: null, latency_ms: 5 };
      addTurn(t.db, sessionId, r);
      return new Date(ms).toISOString();
    };

    // No turn yet, then a turn that offered nothing: no offer.
    expect('offered' in subjectFor(t.db, id, ['1'])).toBe(false);
    store(id, [reply]);
    expect('offered' in subjectFor(t.db, id, ['1'])).toBe(false);

    // An offer, then a turn without one: the offer stays the latest, with its own turn's time.
    const firstAt = store(id, [find(slots('Mon 9:00 AM', 'Mon 10:00 AM')), reply]);
    store(id, [reply]);
    expect(subjectFor(t.db, id, ['1']).offered).toEqual({ at: firstAt, options: slots('Mon 9:00 AM', 'Mon 10:00 AM') });

    // Two find_slots in one turn: the later one, read from the last step back. A failed one offers nothing.
    const laterAt = store(id, [find(slots('Tue 8:00 AM')), find(slots('Wed 1:00 PM', 'Wed 2:00 PM')), reply]);
    store(id, [find([], false), reply]);
    expect(subjectFor(t.db, id, ['1']).offered).toEqual({ at: laterAt, options: slots('Wed 1:00 PM', 'Wed 2:00 PM') });

    // Another session's offer is its own.
    store(other.session.id, [find(slots('Thu 3:00 PM'))]);
    expect(subjectFor(t.db, id, ['1']).offered?.options).toEqual(slots('Wed 1:00 PM', 'Wed 2:00 PM'));

    // Only the last 20 turns are read, as lastOffer reads assistant_turns.
    for (let i = 0; i < 20; i += 1) store(id, [reply]);
    expect('offered' in subjectFor(t.db, id, ['1'])).toBe(false);
  });

  it('a Playground session\'s held offer carries the scenario and via of the turn that made it', () => {
    let ms = T0;
    setClockForTests(() => ms);
    const made = createSession(t.db, { staffId: null, channel: 'sms', patient_id: 'pat_a', scenario_key: null }, 0);
    if (!('session' in made)) throw new Error('expected a session');
    const id = made.session.id;
    const slots = (...labels: string[]) => labels.map((label, i) => ({ slot_id: `slot_${label}_${i}`, label }));
    const find = (options: { slot_id: string; label: string }[]): TurnStep => ({
      at_ms: 1,
      kind: 'action',
      detail: { name: 'find_slots', dry_run: true, args: { type: 'prophy' }, result: { ok: true, value: { options } }, ms: 1 },
    });
    // The policy step runDry's runPolicy writes.
    const placed = (scenario_key: string | null, via: string): TurnStep => ({ at_ms: 0, kind: 'policy', detail: { policy: scenario_key ? 'auto' : 'draft', scenario_key, via } });
    const reply: TurnStep = { at_ms: 2, kind: 'reply', detail: { text: 'Which works for you?', source: 'model' } };
    const store = (steps: TurnStep[]): string => {
      ms += 60_000;
      addTurn(t.db, id, { turn_id: 0, outcome: 'replied', reply: null, steps, tokens_in: null, tokens_out: null, latency_ms: 5 });
      return new Date(ms).toISOString();
    };

    const recallAt = store([placed('recall_reply', 'wf:recall'), find(slots('Mon 9:00 AM', 'Mon 10:00 AM')), reply]);
    store([placed('hours', 'hours'), reply]);
    expect(subjectFor(t.db, id, ['1']).offered).toStrictEqual({ at: recallAt, options: slots('Mon 9:00 AM', 'Mon 10:00 AM'), scenario_key: 'recall_reply', via: 'wf:recall' });

    // A newer offer from a turn that placed no scenario: that offer, with neither field.
    const bareAt = store([placed(null, 'no_scenario'), find(slots('Tue 8:00 AM')), reply]);
    expect(subjectFor(t.db, id, ['1']).offered).toStrictEqual({ at: bareAt, options: slots('Tue 8:00 AM') });
  });

  it("a Playground session holds its active scenario as a conversation does: the newest turn's, while it replied and neither completed nor handed off (FD-161)", () => {
    let ms = T0;
    setClockForTests(() => ms);
    const made = createSession(t.db, { staffId: null, channel: 'sms', patient_id: null, scenario_key: null }, 0);
    if (!('session' in made)) throw new Error('expected a session');
    const id = made.session.id;
    const placed = (scenario_key: string | null, via: string): TurnStep => ({ at_ms: 0, kind: 'policy', detail: { policy: scenario_key ? 'auto' : 'draft', scenario_key, via } });
    const action = (name: string, ok: boolean): TurnStep => ({ at_ms: 1, kind: 'action', detail: { name, dry_run: true, args: {}, result: ok ? { ok: true, value: {} } : { ok: false, error: 'invalid', hint: '' }, ms: 1 } });
    const handoff: TurnStep = { at_ms: 2, kind: 'handoff', detail: { team: 'front_office', priority: 'normal', paused: false, message: null, via: 'no_scenario' } };
    const reply: TurnStep = { at_ms: 3, kind: 'reply', detail: { text: 'May I have your first name?', source: 'model' } };
    const store = (steps: TurnStep[], outcome: TurnResult['outcome'] = 'replied'): string => {
      ms += 60_000;
      addTurn(t.db, id, { turn_id: 0, outcome, reply: null, steps, tokens_in: null, tokens_out: null, latency_ms: 5 });
      return new Date(ms).toISOString();
    };
    const active = () => subjectFor(t.db, id, ['1']).active;

    expect('active' in subjectFor(t.db, id, ['1'])).toBe(false);
    const askedAt = store([placed('new_patient_intake', 'new_patient_intake'), reply]);
    expect(active()).toStrictEqual({ at: askedAt, scenario_key: 'new_patient_intake', via: 'new_patient_intake' });
    // A failed action ends nothing; a workflow's via is kept.
    const recallAt = store([placed('recall_reply', 'wf:recall'), action('book_slot', false), reply]);
    expect(active()).toStrictEqual({ at: recallAt, scenario_key: 'recall_reply', via: 'wf:recall' });
    // Each of these, as the newest turn, ends it.
    const ends: [string, TurnStep[], TurnResult['outcome']][] = [
      ['a booking', [placed('new_patient_intake', 'new_patient_intake'), action('book_slot', true), reply], 'replied'],
      ['a model hand-off', [placed('new_patient_intake', 'new_patient_intake'), action('hand_off', true), reply], 'replied'],
      ['a code hand-off', [placed('new_patient_intake', 'new_patient_intake'), reply, handoff], 'replied'],
      ['a draft', [placed('new_patient_intake', 'new_patient_intake'), reply], 'drafted'],
      ['no scenario', [placed(null, 'no_scenario'), reply], 'replied'],
    ];
    for (const [why, steps, outcome] of ends) {
      store([placed('new_patient_intake', 'new_patient_intake'), reply]);
      expect(active(), why).toBeDefined();
      store(steps, outcome);
      expect(active(), why).toBeUndefined();
    }
  });
});
