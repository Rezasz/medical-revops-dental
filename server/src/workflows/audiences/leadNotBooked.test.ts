import { afterEach, describe, expect, it } from 'vitest';
import { freezeClock, testCadence, tmpDb, type TmpDb } from '../../../test/helpers.js';
import type { CadenceSettings, Channel } from '../../contracts.js';
import { addEvent, openPatientConversation, recordInbound, recordOutbound, updateConversation } from '../../conversations/core.js';
import type { Db } from '../../db/index.js';
import { setClockForTests } from '../../lib/clock.js';
import { enrolment } from '../cadence.js';
import { checkRunExits, getRun, startRun } from '../runs.js';
import { insertWorkflow } from '../store.js';
import type { RunRecord, WorkflowRecord } from '../types.js';
import { leadNotBooked } from './leadNotBooked.js';

// Tuesday 2026-11-10 10:00 in Phoenix. Inbound times are real instants, so every bound here is in hours and days.
const NOW_ISO = '2026-11-10T17:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);
const NOW = new Date(NOW_ISO);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ago = (ms: number): string => new Date(NOW_MS - ms).toISOString();
const SYSTEM = { kind: 'system' } as const;

let restore: (() => void) | null = null;
let t: TmpDb | null = null;
afterEach(() => {
  t?.cleanup();
  t = null;
  restore?.();
  restore = null;
});

function open(): Db {
  restore = freezeClock(NOW_ISO);
  t = tmpDb();
  return t.db;
}

let seq = 0;
/** The person's message arrives at `at` (the clock is moved for the write, then put back). */
function inbound(db: Db, o: { channel?: Channel; address?: string; at: string }): number {
  seq += 1;
  const channel = o.channel ?? 'sms';
  const address = o.address ?? (channel === 'email' ? `lead${seq}@example.com` : `+160255501${String(seq).padStart(2, '0')}`);
  setClockForTests(() => Date.parse(o.at));
  try {
    return recordInbound(db, { channel, address, body: 'Hello', subject: null, media: [], provider_message_id: `m_${seq}` }).conversation.id;
  } finally {
    setClockForTests(() => NOW_MS);
  }
}

/** The first inbound time of a conversation: the anchor. */
const firstInbound = (db: Db, id: number): string =>
  db.prepare("SELECT MIN(created_at) FROM conversation_messages WHERE conversation_id = ? AND direction = 'in'").pluck().get(id) as string;

const booked = (db: Db, id: number, at: string, appointment = 'a_1'): void => void addEvent(db, id, 'visit_booked', { appointment_id: appointment, rescheduled: false, via: 'wf_speed' }, SYSTEM, at);

const members = (db: Db, params: Record<string, unknown> = {}) => leadNotBooked.members(db, leadNotBooked.parse(params), NOW);
const idsOf = (db: Db, params: Record<string, unknown> = {}): number[] => members(db, params).map((m) => Number(m.subject_id)).sort((a, b) => a - b);

function runOf(db: Db, id: number, createdAt = NOW_ISO): RunRecord {
  return {
    id: 1,
    workflow_id: 1,
    workflow_key: 'speed_to_lead_followup',
    subject_kind: 'conversation',
    subject_id: String(id),
    patient_id: null,
    conversation_id: id,
    audience_ref: `conv:${id}`,
    anchor: firstInbound(db, id),
    state: 'active',
    created_at: createdAt,
    last_sent_at: null,
    ended_at: null,
  };
}

function workflow(db: Db): WorkflowRecord<CadenceSettings> {
  const s = testCadence({ audience: { key: 'lead_not_booked', params: {} }, steps: [{ id: 's1', timing: { hours: 24 }, kind: 'message', channel: 'preferred', template: 'Hi {first_name}, it is {practice_name}. Reply STOP to opt out.' }] });
  const inserted = insertWorkflow(db, { key: 'wf_lead', name: 'Lead', description: '', pattern: 'cadence', kind: 'speed_to_lead', status: 'on', seeded: false, banner: null }, s, { kind: 'system' });
  return { ...inserted, settings: s };
}

describe('the lead_not_booked audience', () => {
  it('unlinked unknown sms or email conversations with an inbound in 14 days and no booking', () => {
    const db = open();
    const sms = inbound(db, { at: ago(13 * DAY) });
    const email = inbound(db, { channel: 'email', at: ago(HOUR) });
    // The 14-day bound is an instant: exactly 14 days is in, a millisecond more is out.
    const edge = inbound(db, { at: ago(14 * DAY) });
    const beyond = inbound(db, { at: ago(14 * DAY + 1) });
    // The anchor is the first inbound; a later one is what keeps the person in the window.
    const again = inbound(db, { address: '+16025550180', at: ago(20 * DAY) });
    inbound(db, { address: '+16025550180', at: ago(2 * DAY) });
    const snoozed = inbound(db, { at: ago(DAY) });
    updateConversation(db, snoozed, { status: 'snoozed', snoozed_until: '2026-11-12T17:00:00.000Z' }, SYSTEM);

    // Left out: other channels, a linked or identified conversation, a resolved one, one that booked, one that never heard from them.
    inbound(db, { channel: 'whatsapp', at: ago(HOUR) });
    inbound(db, { channel: 'voice', at: ago(HOUR) });
    inbound(db, { channel: 'webchat', address: 'visitor_abc', at: ago(HOUR) });
    const linked = inbound(db, { at: ago(HOUR) });
    updateConversation(db, linked, { patient_id: 'p_new', identity: 'unverified' }, SYSTEM);
    const identified = inbound(db, { at: ago(HOUR) });
    updateConversation(db, identified, { identity: 'verified' }, SYSTEM);
    const resolved = inbound(db, { at: ago(HOUR) });
    updateConversation(db, resolved, { status: 'resolved' }, SYSTEM);
    const done = inbound(db, { at: ago(HOUR) });
    booked(db, done, ago(30 * 60_000));
    const silent = openPatientConversation(db, { channel: 'sms', address: '+16025550190' }, SYSTEM).conversation.id;
    recordOutbound(db, silent, { body: 'Hello from us', author: { kind: 'workflow', key: 'wf_x' }, delivery: 'sent' });

    expect(idsOf(db)).toEqual([sms, email, edge, again, snoozed].sort((a, b) => a - b));

    // The member is the conversation: its id is the subject and the conversation, `conv:<id>` the episode, the first inbound the
    // anchor; the person is not named and has no language yet.
    expect(members(db).find((m) => m.subject_id === String(again))).toEqual({
      subject_id: String(again),
      patient_id: null,
      conversation_id: again,
      audience_ref: `conv:${again}`,
      anchor: ago(20 * DAY),
      rank: 0,
      first_name: null,
      language: null,
    });
    expect(firstInbound(db, again)).toBe(ago(20 * DAY));
    expect(leadNotBooked).toMatchObject({ key: 'lead_not_booked', kind: 'speed_to_lead', subject: 'conversation', anchor: 'instant', goal: 'booked', reply_scenario: 'new_patient_intake' });

    // `within_days` is the window: 3 days keeps the two with a recent inbound; 30 reaches the one 14 days and a millisecond back.
    expect(idsOf(db, { within_days: 3 })).toEqual([email, again, snoozed].sort((a, b) => a - b));
    expect(idsOf(db, { within_days: 1 })).toEqual([email, snoozed].sort((a, b) => a - b));
    expect(idsOf(db, { within_days: 30 })).toEqual([sms, email, edge, beyond, again, snoozed].sort((a, b) => a - b));
  });

  it('a visit_booked event on the conversation is the goal', () => {
    const db = open();
    const id = inbound(db, { at: ago(DAY) });
    const other = inbound(db, { at: ago(DAY) });
    const run = runOf(db, id);
    const goal = (): { ref: string; at: string } | null => leadNotBooked.goalMet(db, run, NOW);
    expect(goal()).toBeNull();

    // Another conversation's booking, and anything that is not a booking, is not the goal.
    booked(db, other, '2026-11-10T17:00:05.000Z', 'a_other');
    addEvent(db, id, 'status', { from: 'open', to: 'open' }, SYSTEM, '2026-11-10T17:00:05.000Z');
    expect(goal()).toBeNull();
    // A booking from before the run began is not the run's goal.
    booked(db, id, '2026-11-10T16:59:59.999Z', 'a_before');
    expect(goal()).toBeNull();

    // After it began is: its appointment is the ref.
    booked(db, id, '2026-11-10T17:00:01.000Z', 'a_after');
    expect(goal()).toEqual({ ref: 'a_after', at: '2026-11-10T17:00:01.000Z' });
    // A booking at the run's own instant counts too.
    const exact = inbound(db, { at: ago(DAY) });
    booked(db, exact, NOW_ISO, 'a_exact');
    expect(leadNotBooked.goalMet(db, runOf(db, exact), NOW)).toEqual({ ref: 'a_exact', at: NOW_ISO });
  });

  it('a booking after the run started ends it as booked, by the engine\'s own exit check', () => {
    const db = open();
    const wf = workflow(db);
    const id = inbound(db, { at: ago(2 * HOUR) });
    const wait = inbound(db, { at: ago(2 * HOUR) });
    const out = enrolment(db, wf, leadNotBooked, NOW);
    expect(out.eligible.map((e) => e.member.subject_id)).toEqual([String(id), String(wait)]);
    const [a, b] = out.eligible.map((e) => startRun(db, wf.id, 'conversation', e.member, e.start, NOW) as number);
    // The run holds the conversation and no patient; its first step is 24 hours after the first inbound.
    expect(getRun(db, a as number)).toMatchObject({ subject_kind: 'conversation', subject_id: String(id), conversation_id: id, patient_id: null, audience_ref: `conv:${id}`, anchor: ago(2 * HOUR), next_step_id: 's1' });
    expect(getRun(db, a as number)?.next_due_at).toBe(new Date(NOW_MS - 2 * HOUR + 24 * HOUR).toISOString());

    expect(checkRunExits(db, wf, leadNotBooked, a as number, NOW)).toBe('active');
    booked(db, id, '2026-11-10T17:05:00.000Z', 'a_won');
    expect(checkRunExits(db, wf, leadNotBooked, a as number, NOW)).toBe('exited');
    expect(getRun(db, a as number)).toMatchObject({ state: 'exited', exit_reason: 'booked', goal: 'booked', goal_ref: 'a_won' });
    expect(checkRunExits(db, wf, leadNotBooked, b as number, NOW)).toBe('active');
  });

  it('a resolved conversation drops out; one linked to a new patient after enrolment stays until it books', () => {
    const db = open();
    const wf = workflow(db);
    const resolved = inbound(db, { at: ago(2 * HOUR) });
    const linked = inbound(db, { at: ago(2 * HOUR) });
    const out = enrolment(db, wf, leadNotBooked, NOW);
    expect(out.eligible).toHaveLength(2);
    const run: Record<number, number> = {};
    for (const e of out.eligible) run[e.member.conversation_id as number] = startRun(db, wf.id, 'conversation', e.member, e.start, NOW) as number;

    // Staff close the thread: the run is not eligible any more.
    updateConversation(db, resolved, { status: 'resolved' }, SYSTEM);
    expect(checkRunExits(db, wf, leadNotBooked, run[resolved] as number, NOW)).toBe('exited');
    expect(getRun(db, run[resolved] as number)).toMatchObject({ state: 'exited', exit_reason: 'not_eligible' });

    // A new patient is registered from the thread: the run goes on, though the audience no longer lists it, and nothing enrols it twice.
    updateConversation(db, linked, { patient_id: 'p_new', identity: 'unverified' }, SYSTEM);
    expect(idsOf(db)).toEqual([]);
    expect(leadNotBooked.stillMatches(db, {}, runOf(db, linked), NOW)).toBe(true);
    expect(checkRunExits(db, wf, leadNotBooked, run[linked] as number, NOW)).toBe('active');
    expect(enrolment(db, wf, leadNotBooked, NOW).eligible).toEqual([]);
    expect(db.prepare('SELECT COUNT(*) FROM workflow_runs WHERE conversation_id = ?').pluck().get(linked)).toBe(1);

    // Until it books.
    booked(db, linked, '2026-11-10T17:30:00.000Z', 'a_linked');
    expect(checkRunExits(db, wf, leadNotBooked, run[linked] as number, NOW)).toBe('exited');
    expect(getRun(db, run[linked] as number)).toMatchObject({ state: 'exited', exit_reason: 'booked', goal: 'booked', goal_ref: 'a_linked' });
  });

  it('it stops matching when the conversation is resolved or a visit was booked on it, whenever the booking was made', () => {
    const db = open();
    const id = inbound(db, { at: ago(DAY) });
    const run = runOf(db, id);
    expect(leadNotBooked.stillMatches(db, {}, run, NOW)).toBe(true);
    booked(db, id, '2026-11-10T16:00:00.000Z');
    expect(leadNotBooked.stillMatches(db, {}, run, NOW)).toBe(false);
    const fresh = inbound(db, { at: ago(DAY) });
    expect(leadNotBooked.stillMatches(db, {}, runOf(db, fresh), NOW)).toBe(true);
    updateConversation(db, fresh, { status: 'resolved' }, SYSTEM);
    expect(leadNotBooked.stillMatches(db, {}, runOf(db, fresh), NOW)).toBe(false);
    // A conversation that is not there matches nothing.
    expect(leadNotBooked.stillMatches(db, {}, { ...runOf(db, fresh), conversation_id: 9999, subject_id: '9999' }, NOW)).toBe(false);
  });

  it('params outside their ranges are refused', () => {
    expect(leadNotBooked.parse({})).toEqual({ within_days: 14 });
    expect(leadNotBooked.parse({ within_days: 1 })).toEqual({ within_days: 1 });
    expect(leadNotBooked.parse({ within_days: 30 })).toEqual({ within_days: 30 });
    for (const bad of [{ within_days: 0 }, { within_days: 31 }, { within_days: 14.5 }, { within_days: '14' }, { within_days: null }, { days: 14 }]) {
      expect(() => leadNotBooked.parse(bad), JSON.stringify(bad)).toThrow();
    }
    expect(leadNotBooked.params.map((p) => [p.name, p.type, p.min, p.max, p.unit, p.default])).toEqual([['within_days', 'int', 1, 30, 'days', 14]]);
  });

  it('a conversation linked to a patient is left out even while its identity is still unknown', () => {
    const db = open();
    const stranger = inbound(db, { at: ago(HOUR) });
    const linked = inbound(db, { at: ago(HOUR) });
    // Linked by patient_id alone: identity stays 'unknown', so only the patient_id condition can leave it out.
    updateConversation(db, linked, { patient_id: 'p_linked' }, SYSTEM);
    expect(db.prepare('SELECT identity FROM conversations WHERE id = ?').pluck().get(linked)).toBe('unknown');
    expect(idsOf(db)).toEqual([stranger]);
  });

  it('an ad or form lead with no reply is a member from its lead_received time', () => {
    const db = open();
    const lead = (address: string, channel: Channel = 'sms'): number => openPatientConversation(db, { channel, address }, SYSTEM).conversation.id;
    const received = (id: number, at: string, detail: Record<string, string | number> = { source: 'ad', lead: 1 }): void => void addEvent(db, id, 'lead_received', detail, SYSTEM, at);
    // An ad lead that never answered: a member, anchored at its lead_received time.
    const ad = lead('+16025550161');
    received(ad, ago(2 * HOUR));
    // An email form lead that answered a day later: the earlier of the two, the lead_received time.
    const form = lead('lead.form@example.com', 'email');
    received(form, ago(3 * DAY), { source: 'form', form: 'contact' });
    setClockForTests(() => NOW_MS - DAY);
    recordInbound(db, { channel: 'email', address: 'lead.form@example.com', body: 'Hello', subject: null, media: [], provider_message_id: 'm_form' });
    setClockForTests(() => NOW_MS);
    // A person who wrote first and sent a form later: still the first inbound.
    const wroteFirst = inbound(db, { address: '+16025550162', at: ago(5 * DAY) });
    received(wroteFirst, ago(4 * DAY), { source: 'form', form: 'contact' });

    // Left out: a lead older than the window, one that booked, one linked to a patient, a resolved one, a WhatsApp one.
    received(lead('+16025550163'), ago(14 * DAY + 1));
    const done = lead('+16025550164');
    received(done, ago(HOUR));
    booked(db, done, ago(30 * 60_000));
    const linked = lead('+16025550165');
    received(linked, ago(HOUR));
    updateConversation(db, linked, { patient_id: 'p_lead', identity: 'unverified' }, SYSTEM);
    const closed = lead('+16025550166');
    received(closed, ago(HOUR));
    updateConversation(db, closed, { status: 'resolved' }, SYSTEM);
    received(lead('+16025550167', 'whatsapp'), ago(HOUR));

    expect(idsOf(db)).toEqual([ad, form, wroteFirst]);
    const anchor = (id: number): string | undefined => members(db).find((m) => m.subject_id === String(id))?.anchor;
    expect([anchor(ad), anchor(form), anchor(wroteFirst)]).toEqual([ago(2 * HOUR), ago(3 * DAY), ago(5 * DAY)]);
    expect(members(db).find((m) => m.subject_id === String(ad))).toEqual({
      subject_id: String(ad),
      patient_id: null,
      conversation_id: ad,
      audience_ref: `conv:${ad}`,
      anchor: ago(2 * HOUR),
      rank: 0,
      first_name: null,
      language: null,
    });
    // The window reaches back to the lead_received time too.
    expect(idsOf(db, { within_days: 1 })).toEqual([ad, form]);
  });
});
