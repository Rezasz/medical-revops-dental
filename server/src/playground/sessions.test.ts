import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { seedAgent, tmpDb, type TmpDb } from '../../test/helpers.js';
import { findCrmPatientsByAddress } from '../crm/read.js';
import { applyFull } from '../crm/store.js';
import type { Patient } from '../integrations/contracts/pms.js';
import { setClockForTests } from '../lib/clock.js';
import { addMessage, createSession, pauseSession, playerConversation, subjectFor } from './sessions.js';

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
});
