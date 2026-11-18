import { describe, expect, it } from 'vitest';
import type { Appointment, IncompleteNote, Patient, Provider, TreatmentPlan } from '../../integrations/contracts/pms.js';
import { zonedInstant } from '../../lib/time.js';
import { dueEffects, dueReplies, NIGHT_RULES, ruleOf, type NightContext, type NightMessage, type VaState } from './script.js';

// Pure: every patient here is invented, and the rules never see a name.
const TZ = 'America/Phoenix';
const DAY = '2026-11-10';
const PRACTICE = '+16025550100';
const at = (time: string, date = DAY): Date => zonedInstant(date, time, TZ);

let n = 0;
function patient(id: string, o: Partial<Patient> = {}): Patient {
  n += 1;
  return {
    id,
    first_name: `Invented${n}`,
    last_name: 'Test',
    date_of_birth: '1980-01-01',
    phone: `+1602555${String(1000 + n).padStart(4, '0')}`.replace(/0199$/, '0198'),
    email: null,
    household_id: null,
    preferred_channel: 'sms',
    preferred_language: 'en',
    contact_prefs: { sms: true, email: true, phone: true },
    insurance: { carrier: 'Invented Mutual', plan_type: 'ppo', member_id_last4: '0000' },
    recall_type: 'prophy',
    recall_due: '2026-11-01',
    last_visit: '2026-05-01',
    medical_alert: false,
    status: 'active',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...o,
  };
}
const va = (id: string, o: Partial<Patient> = {}): Patient => patient(id, { insurance: { carrier: 'Invented VA', plan_type: 'va', member_id_last4: '0000' }, ...o });

function visit(id: string, patientId: string, o: Partial<Appointment> = {}): Appointment {
  return {
    id,
    patient_id: patientId,
    provider_id: 'doc',
    operatory_id: 'op1',
    date: DAY,
    start: '09:00',
    end: '10:00',
    type: 'filling',
    procedures: [],
    status: 'completed',
    booked_by: 'staff',
    note: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...o,
  };
}

const PROVIDERS: Provider[] = [
  { id: 'doc', name: 'Invented Dentist', kind: 'dentist', title: 'DDS', color: '#000000' },
  { id: 'hyg', name: 'Invented Hygienist', kind: 'hygienist', title: 'RDH', color: '#111111' },
];

let seq = 0;
/** A text the practice sent, or the patient's reply, at a time on the night's first day. A text out carries the ref `send_<seq>`. */
function msg(p: Patient, time: string, o: Partial<NightMessage> = {}): NightMessage {
  seq += 1;
  const direction = o.direction ?? 'outbound';
  return { seq, direction, party: p.phone as string, at: at(time), status: 'delivered', client_ref: direction === 'outbound' ? `send_${seq}` : null, ...o };
}

function ctx(o: Partial<NightContext> & { time: string }): NightContext {
  const { time, ...rest } = o;
  // Unless a test says otherwise, every text the practice sent was Recall's.
  const recallRefs = new Set((rest.messages ?? []).flatMap((m) => (m.client_ref === null ? [] : [m.client_ref])));
  return {
    now: at(time),
    tz: TZ,
    practice_phone: PRACTICE,
    first_day: DAY,
    patients: [],
    appointments: [],
    plans: [],
    notes: [],
    providers: PROVIDERS,
    messages: [],
    recall_refs: recallRefs,
    va: () => null,
    fired: new Set<string>(),
    ...rest,
  };
}

const keys = (c: NightContext, fired: ReadonlySet<string> = c.fired): string[] => dueReplies(c, fired).map((r) => r.key);
const crownPlan = (patientId: string, code = 'D2740'): TreatmentPlan => ({
  id: `plan_${patientId}`,
  patient_id: patientId,
  created_on: '2026-10-01',
  status: 'open',
  items: [{ id: `item_${patientId}`, cdt_code: code, description: code === 'D2740' ? 'Crown, porcelain/ceramic' : 'Resin composite, one surface, posterior', tooth: '14', priority: 'A', fee_cents: 120000, status: 'proposed' }],
});

describe('the night script', () => {
  it('rules pick recipients by patient data in send order and fire once', () => {
    n = 0;
    seq = 0;
    const a1 = patient('a1');
    const a2 = patient('a2', { preferred_language: 'es' });
    const a3 = va('a3'); // VA: no recall rule takes it
    const shared = '+16025559001';
    const a4 = patient('a4', { phone: shared });
    const a5 = patient('a5', { phone: shared }); // a number two patients hold: nobody can tell who texts
    const a6 = patient('a6'); // already has a hygiene visit booked
    const a7 = patient('a7');
    const a8 = patient('a8');
    const a9 = patient('a9');
    const a10 = patient('a10');
    const a11 = patient('a11');
    const away = patient('away', { preferred_language: 'es' });
    const order = [a1, a2, a3, a4, a6, a7, a8, a9, a10, a11, away];
    const messages = order.map((p, i) => msg(p, `18:${String(i).padStart(2, '0')}`));
    const base = ctx({
      time: '18:24',
      patients: [a11, a10, a9, a8, a7, a6, a5, a4, a3, a2, a1, away], // not in send order: the order comes from the messages
      appointments: [visit('future', 'a6', { type: 'prophy', status: 'scheduled', date: '2026-11-20' })],
      messages,
    });

    // 18:24: a1 (18:00) and a2 (18:01) are past 20 minutes; a7 (18:05) is not due until 18:25.
    const first = dueReplies(base, new Set());
    expect(first.map((r) => [ruleOf(r.key), r.key.split(':')[1], r.body])).toEqual([
      ['recall_yes_1', 'a1', 'Yes please, do you have anything next week?'],
      ['recall_es', 'a2', 'Sí, quisiera hacer una cita para la limpieza, por favor.'],
    ]);
    expect(first.map((r) => [r.from, r.to])).toEqual([[a1.phone, PRACTICE], [a2.phone, PRACTICE]]);

    // Everyone is due at 19:00: the next English recipients in send order, never the VA, shared or booked ones. The fifth recipient on (a8, a9...) that no rule used is stop's.
    const late = { ...base, now: at('19:00') };
    const all = dueReplies(late, new Set());
    expect(all.map((r) => r.key)).toEqual(['recall_yes_1:a1', 'recall_yes_2:a7', 'recall_yes_3:a8', 'recall_es:a2', 'stop:a9']);
    expect(all.find((r) => r.key === 'stop:a9')?.body).toBe('STOP');
    for (const skipped of ['a3', 'a4', 'a5', 'a6']) expect(all.map((r) => r.key).join(' '), skipped).not.toContain(`:${skipped}`);

    // Once a night: fired keys do not come back, even when the booking they led to changes who is eligible.
    const fired = new Set(all.map((r) => r.key));
    expect(keys(late, fired)).toEqual([]);
    const booked = { ...late, appointments: [...late.appointments, visit('b1', 'a1', { type: 'prophy', status: 'scheduled', date: '2026-11-18' })] };
    expect(keys(booked, fired)).toEqual([]);
    expect(keys({ ...booked, now: at('23:45') }, fired)).toEqual([]);
    // A slot that fired keeps its patient while the rest are still waiting.
    const half = new Set(['recall_yes_1:a1']);
    expect(keys(booked, half)).toEqual(['recall_yes_2:a7', 'recall_yes_3:a8', 'recall_es:a2', 'stop:a9']);
    // Nobody is in two rules.
    expect(new Set(all.map((r) => r.key.split(':')[1])).size).toBe(all.length);
    expect(NIGHT_RULES.map((r) => r.key)).toEqual(['recall_yes_1', 'recall_yes_2', 'recall_yes_3', 'recall_es', 'stop', 'va_booking', 'day_close', 'crown_question']);
  });

  it('stop takes the fifth recall recipient, 30 minutes after that recall text, skips a failed text, and is skipped when there is no fifth', () => {
    n = 0;
    seq = 0;
    const early = patient('s0'); // another workflow texted this one at 17:59 and Recall never did: not a recall recipient
    const ps = ['s1', 's2', 's3', 's4'].map((id) => patient(id));
    const dead = patient('s5', { phone: '+16025550199' });
    const sixth = patient('s6');
    const other = msg(early, '17:59');
    // s6 was texted by another workflow first, at 17:50: the 30 minutes count from Recall's own text at 18:00.
    const otherFirst = msg(sixth, '17:50');
    const messages = [...ps, dead, sixth].map((p, i) => msg(p, '18:00', i === 4 ? { status: 'failed' } : {}));
    const all = [other, otherFirst, ...messages];
    const recall = new Set(messages.map((m) => m.client_ref as string));
    const c = ctx({ time: '18:29', patients: [early, ...ps, dead, sixth], messages: all, recall_refs: recall });
    // The four recall rules took s1-s4 (the stop rule needs a fifth: the failed text is no recipient, s6 is).
    expect(keys({ ...c, now: at('18:20') }).filter((k) => k.startsWith('stop'))).toEqual([]);
    expect(keys({ ...c, now: at('18:30') }).filter((k) => k.startsWith('stop'))).toEqual(['stop:s6']);
    expect(keys({ ...c, now: at('18:30') }).filter((k) => k.startsWith('recall_'))).toEqual(['recall_yes_1:s1', 'recall_yes_2:s2', 'recall_yes_3:s3']);
    const few = ctx({ time: '19:00', patients: ps.slice(0, 4), messages: messages.slice(0, 4) });
    expect(keys(few).filter((k) => k.startsWith('stop'))).toEqual([]);
  });

  it('the recall rules pick only patients a recall text went to, in that text\'s order', () => {
    n = 0;
    seq = 0;
    const t1 = patient('t1'); // texted by another workflow only: recall-due, but Recall never texted them
    const x = patient('x1'); // texted by another workflow first, at 18:02, and by Recall at 18:08
    const r1 = patient('r1');
    const r2 = patient('r2');
    const messages = [msg(t1, '18:00'), msg(x, '18:02'), msg(r1, '18:05'), msg(x, '18:08'), msg(r2, '18:10')];
    const recallRefs = new Set([messages[2], messages[3], messages[4]].map((m) => m?.client_ref as string));
    const c = ctx({ time: '18:24', patients: [t1, x, r1, r2], messages, recall_refs: recallRefs });
    // t1's text is the earliest and 20 minutes are past, yet nothing is due before r1's recall text (18:05) plus 20 minutes.
    expect(keys(c)).toEqual([]);
    expect(keys({ ...c, now: at('18:25') })).toEqual(['recall_yes_1:r1']);
    // x counts from Recall's text (18:08, due 18:28), not from the other workflow's (18:02, which would be 18:22).
    expect(keys({ ...c, now: at('18:27') })).toEqual(['recall_yes_1:r1']);
    const due = dueReplies({ ...c, now: at('18:28') }, new Set());
    expect(due.map((r) => [r.key, r.at.toISOString()])).toEqual([['recall_yes_1:r1', at('18:25').toISOString()], ['recall_yes_2:x1', at('18:28').toISOString()]]);
    // At 19:00 the order is the order of the recall texts, and t1 is nowhere.
    const late = keys({ ...c, now: at('19:00') });
    expect(late).toEqual(['recall_yes_1:r1', 'recall_yes_2:x1', 'recall_yes_3:r2']);
    expect(late.join(' ')).not.toContain('t1');
    // With no text of Recall's at all the rules wait for their 18:45 fallback, whoever else was texted.
    const none = { ...c, recall_refs: new Set<string>() };
    expect(keys({ ...none, now: at('18:44') })).toEqual([]);
    expect(keys({ ...none, now: at('18:45') })).toEqual(['recall_yes_1:t1', 'recall_yes_2:x1', 'recall_yes_3:r1']);
  });

  it('va_booking picks a VA patient whose authorization is pending or expired, and the other rules skip VA patients', () => {
    n = 0;
    seq = 0;
    const states: Record<string, VaState> = { v1: 'approved', v2: 'pending', v3: 'expired', v4: 'pending', v0: 'expired' };
    const v0 = va('v0', { phone: null }); // no mobile phone
    const v1 = va('v1'); // approved: first in id order, but nothing to raise
    const v2 = va('v2', { status: 'inactive' });
    const v3 = va('v3');
    const v4 = va('v4');
    const e1 = patient('e1');
    const ctxFor = (extra: Partial<NightContext>): NightContext =>
      ctx({
        time: '19:29',
        patients: [v0, v1, v2, v3, v4, e1],
        // The practice texted every VA patient and one other, and each VA patient is due for recall.
        messages: [v1, v2, v3, v4, e1].map((p) => msg(p, '18:00')),
        va: (id) => states[id] ?? null,
        ...extra,
      });

    expect(keys(ctxFor({ now: at('19:29') })).filter((k) => k.startsWith('va_booking'))).toEqual([]);
    const due = dueReplies(ctxFor({ now: at('19:30') }), new Set());
    expect(due.filter((r) => ruleOf(r.key) === 'va_booking').map((r) => [r.key, r.body, r.from])).toEqual([
      ['va_booking:v3', 'Hi, can I book a cleaning next week?', v3.phone],
    ]);
    // Recall's rules texted the one plain patient and nobody on the VA's plan.
    expect(due.filter((r) => ruleOf(r.key) !== 'va_booking').map((r) => r.key)).toEqual(['recall_yes_1:e1']);

    // A VA patient with a visit on the books is not one to book; the next one is. No authorization on file: skipped.
    const busy = ctxFor({ now: at('19:30'), appointments: [visit('vv', 'v3', { status: 'scheduled', date: '2026-11-17' })] });
    expect(keys(busy).filter((k) => k.startsWith('va_booking'))).toEqual(['va_booking:v4']);
    const none = ctxFor({ now: at('19:30'), va: () => null });
    expect(keys(none).filter((k) => k.startsWith('va_booking'))).toEqual([]);
    // Fired once; the follow-up comes with the practice's next message.
    const fired = new Set(['va_booking:v3']);
    expect(keys(ctxFor({ now: at('19:30') }), fired).filter((k) => k.startsWith('va_booking'))).toEqual([]);
  });

  it('day_close leaves one incomplete note on the day\'s last completed visit, or the last held one when none is completed, once', () => {
    const day = [
      visit('d1', 'p1', { start: '08:00' }),
      visit('d2', 'p2', { start: '10:00' }),
      visit('d3', 'p3', { start: '13:00' }), // already has a note
      visit('d4', 'p4', { start: '15:00', status: 'cancelled' }),
      visit('d5', 'p5', { start: '16:00', provider_id: 'hyg' }), // the hygienist's
      visit('d6', 'p6', { start: '09:00', date: '2026-11-11' }), // another day
    ];
    const note: IncompleteNote = { id: 'note_x', appointment_id: 'd3', patient_id: 'p3', provider_id: 'doc', date: DAY, missing: 'signature' };
    const c = ctx({ time: '16:30', appointments: day, notes: [note] });
    expect(dueEffects(c, new Set())).toEqual([{ key: 'day_close:d2', effect: 'incomplete_note', appointment_id: 'd2', at: c.now }]);
    // Once: after it fired nothing else is added, whatever the day holds.
    expect(dueEffects(c, new Set(['day_close:d2']))).toEqual([]);
    expect(dueEffects({ ...c, notes: [note, { ...note, id: 'note_y', appointment_id: 'd2' }] }, new Set(['day_close:d2']))).toEqual([]);
    // It never shows up as a reply.
    expect(dueReplies(c, new Set())).toEqual([]);

    // Today's visits are still "confirmed" in Dentrix at closing: the last held one is taken, never a cancelled one.
    const held = ctx({ time: '16:30', appointments: [visit('h1', 'p1', { start: '08:00', status: 'confirmed' }), visit('h2', 'p2', { start: '13:30', status: 'scheduled' }), visit('h3', 'p3', { start: '15:00', status: 'no_show' })] });
    expect(dueEffects(held, new Set()).map((e) => e.appointment_id)).toEqual(['h2']);
    expect(dueEffects(ctx({ time: '16:30' }), new Set())).toEqual([]);
  });

  it('day_close passes over a VA patient\'s visit', () => {
    n = 0;
    seq = 0;
    const p1 = patient('p1');
    const p2 = patient('p2');
    const pv = va('pv');
    const day = [visit('d1', 'p1', { start: '08:00' }), visit('d2', 'p2', { start: '10:00' }), visit('d3', 'pv', { start: '15:00' })];
    // The VA patient's visit is the day's last, but completing it would raise a VA item: the note goes on the last visit of a patient who is not on the VA plan.
    const c = ctx({ time: '16:30', patients: [p1, p2, pv], appointments: day });
    expect(dueEffects(c, new Set()).map((e) => [e.key, e.appointment_id])).toEqual([['day_close:d2', 'd2']]);
    // The same when the day's visits are still held in Dentrix at closing.
    const held = day.map((a) => ({ ...a, status: 'confirmed' as const }));
    expect(dueEffects({ ...c, appointments: held }, new Set()).map((e) => e.appointment_id)).toEqual(['d2']);
    // A completed visit of a patient who is not on the plan still goes first, and a VA patient's completed one never takes it from a held one.
    const mixed = [visit('m1', 'p1', { start: '08:00', status: 'confirmed' }), visit('m2', 'pv', { start: '09:00' })];
    expect(dueEffects({ ...c, appointments: mixed }, new Set()).map((e) => e.appointment_id)).toEqual(['m1']);
    // Only VA patients' visits: no note.
    expect(dueEffects({ ...c, appointments: [day[2] as Appointment] }, new Set())).toEqual([]);
  });

  it('a follow-up waits for the practice\'s next message', () => {
    n = 0;
    seq = 0;
    const en = patient('f1');
    const es = patient('f2', { preferred_language: 'es' });
    const out1 = msg(en, '18:00');
    const out2 = msg(es, '18:00');
    const in1 = msg(en, '18:20', { direction: 'inbound' });
    const in2 = msg(es, '18:20', { direction: 'inbound' });
    const fired = new Set(['recall_yes_1:f1', 'recall_es:f2']);
    const c = ctx({ time: '18:30', patients: [en, es], messages: [out1, out2, in1, in2], fired });
    // Replied, and no message has come back yet: nothing to say.
    expect(dueReplies(c, fired)).toEqual([]);
    // A failed text does not count as the practice's next message.
    const failed = msg(en, '18:21', { status: 'failed' });
    expect(dueReplies({ ...c, messages: [...c.messages, failed] }, fired)).toEqual([]);
    // The next message to one of them releases that patient's follow-up only.
    const next = msg(en, '18:22');
    const released = dueReplies({ ...c, messages: [...c.messages, next] }, fired);
    expect(released.map((r) => [r.key, r.body, r.at.toISOString()])).toEqual([['recall_yes_1:f1:followup', 'The first one works for me, thanks!', next.at.toISOString()]]);
    const nextEs = msg(es, '18:23');
    const both = dueReplies({ ...c, messages: [...c.messages, next, nextEs] }, fired);
    expect(both.map((r) => r.body)).toEqual(['The first one works for me, thanks!', 'La primera está bien, gracias.']);
    // Once.
    const done = new Set([...fired, 'recall_yes_1:f1:followup', 'recall_es:f2:followup']);
    expect(dueReplies({ ...c, messages: [...c.messages, next, nextEs], fired: done }, done)).toEqual([]);
    // The stop rule has no follow-up.
    const stopper = patient('f3');
    expect(NIGHT_RULES.find((r) => r.key === 'stop')).toBeDefined();
    const sc = ctx({ time: '19:00', patients: [stopper], messages: [msg(stopper, '18:00'), msg(stopper, '18:30', { direction: 'inbound' }), msg(stopper, '18:40')], fired: new Set(['stop:f3']) });
    expect(dueReplies(sc, sc.fired).filter((r) => ruleOf(r.key) === 'stop')).toEqual([]);
  });

  it('a recall-yes patient picks from each offer until a visit is on the books (FD-165)', () => {
    n = 0;
    seq = 0;
    const p = patient('k1');
    const v = va('k2');
    const out1 = msg(p, '18:00');
    const yes = msg(p, '18:20', { direction: 'inbound' });
    const offer = msg(p, '18:21');
    const vaAsk = msg(v, '19:30', { direction: 'inbound', client_ref: null });
    const vaOffer = msg(v, '19:31');
    const base = ctx({ time: '19:45', patients: [p, v], messages: [out1, yes, offer, vaAsk, vaOffer], va: (id) => (id === 'k2' ? 'pending' : null) });
    const fired = new Set(['recall_yes_1:k1', 'va_booking:k2']);
    const c = { ...base, fired };
    // The practice offered times: each patient picks the first one.
    expect(dueReplies(c, fired).map((r) => [r.key, r.body])).toEqual([
      ['recall_yes_1:k1:followup', 'The first one works for me, thanks!'],
      ['va_booking:k2:followup', 'The first one works for me, thanks!'],
    ]);

    // The pick lost its time (FD-162: nothing is booked in that turn), and the practice offers again: the patient picks again.
    const pick = msg(p, '20:00', { direction: 'inbound' });
    const vaPick = msg(v, '20:00', { direction: 'inbound' });
    const picked = new Set([...fired, 'recall_yes_1:k1:followup', 'va_booking:k2:followup']);
    const waiting = { ...c, now: at('20:10'), messages: [...c.messages, pick, vaPick], fired: picked };
    // Not before the practice has answered the pick.
    expect(dueReplies(waiting, picked)).toEqual([]);
    const reoffer = msg(p, '20:01');
    const vaReoffer = msg(v, '20:01');
    const again = { ...waiting, messages: [...waiting.messages, reoffer, vaReoffer] };
    expect(dueReplies(again, picked).map((r) => [r.key, r.body, r.at.toISOString()])).toEqual([
      ['recall_yes_1:k1:followup:2', 'The first one works for me, thanks!', reoffer.at.toISOString()],
      ['va_booking:k2:followup:2', 'The first one works for me, thanks!', vaReoffer.at.toISOString()],
    ]);

    // A pick that booked is answered by its confirmation: with the visit on the books, nobody picks again.
    const booked = {
      ...again,
      appointments: [visit('b1', 'k1', { type: 'prophy', status: 'scheduled', date: '2026-11-18' }), visit('b2', 'k2', { type: 'prophy', status: 'scheduled', date: '2026-11-19' })],
    };
    expect(dueReplies(booked, picked)).toEqual([]);

    // At most four picks a patient, whatever the practice keeps offering.
    const four = new Set([...picked, 'recall_yes_1:k1:followup:2', 'recall_yes_1:k1:followup:3', 'recall_yes_1:k1:followup:4', 'va_booking:k2:followup:2', 'va_booking:k2:followup:3', 'va_booking:k2:followup:4']);
    const more = { ...again, messages: [...again.messages, msg(p, '21:00', { direction: 'inbound' }), msg(p, '21:01'), msg(v, '21:00', { direction: 'inbound' }), msg(v, '21:01')], fired: four };
    expect(dueReplies(more, four)).toEqual([]);
  });

  it('the crown question falls back to an unprompted text at 20:15, and the recall rules to unprompted texts at 18:45 when no message reached enough patients', () => {
    n = 0;
    seq = 0;
    const gone = patient('g0', { status: 'inactive' });
    const noPhone = patient('g1', { phone: null });
    const dead = patient('g2', { phone: '+16025550199' });
    const sharedA = patient('g3', { phone: '+16025559002' });
    const sharedB = patient('g4', { phone: '+16025559002' });
    const vaP = va('g5');
    const good = ['g6', 'g7', 'g8', 'g9'].map((id) => patient(id));
    const gEs = patient('g10', { preferred_language: 'es' });
    const noSms = patient('g11', { contact_prefs: { sms: false, email: true, phone: true } });
    const patients = [gone, noPhone, dead, sharedA, sharedB, vaP, noSms, ...good, gEs];
    const c = ctx({ time: '18:30', patients, recall_refs: new Set() });

    // Nobody was texted by Recall (and, as FD-130 found, a patient another workflow texted is no recall recipient). Before 18:30 nothing is due; at 18:30 the rules are short, the texts come at 18:45.
    expect(keys({ ...c, now: at('18:29') })).toEqual([]);
    expect(keys(c)).toEqual([]);
    const evening = dueReplies({ ...c, now: at('18:45') }, new Set());
    expect(evening.map((r) => [r.key, r.body])).toEqual([
      ['recall_yes_1:g6', "Hi, I think I'm due for a cleaning. Do you have anything next week?"],
      ['recall_yes_2:g7', "Hi, I think I'm due for a cleaning. Do you have anything next week?"],
      ['recall_yes_3:g8', "Hi, I think I'm due for a cleaning. Do you have anything next week?"],
      ['recall_es:g10', 'Hola, creo que me toca una limpieza. ¿Tienen algo disponible la próxima semana?'],
    ]);
    // Texts from other workflows change nothing: with no ref of Recall's, the same patients text at 18:45.
    const texted = { ...c, messages: good.map((p) => msg(p, '18:00')) };
    expect(texted.recall_refs.size).toBe(0);
    expect(dueReplies({ ...texted, now: at('18:45') }, new Set()).map((r) => r.key)).toEqual(evening.map((r) => r.key));
    expect(keys({ ...texted, now: at('18:44') })).toEqual([]);
    // The fallback's follow-up is the same as the prompted one.
    const fired = new Set(evening.map((r) => r.key));
    const replies = evening.map((r) => msg({ ...gEs, phone: r.from }, '18:46', { direction: 'inbound' }));
    const answers = evening.map((r) => msg({ ...gEs, phone: r.to === PRACTICE ? r.from : r.to }, '18:47'));
    const followed = dueReplies({ ...c, now: at('18:50'), fired, messages: [...replies, ...answers] }, fired);
    expect(followed.map((r) => r.body)).toEqual(['The first one works for me, thanks!', 'The first one works for me, thanks!', 'The first one works for me, thanks!', 'La primera está bien, gracias.']);

    // The crown question: no patient with a proposed crown was texted by 20:00, so one with a number texts at 20:15.
    // Not due for recall, so only the crown rule can take them.
    const crown = patient('c1', { recall_due: null });
    const crownLone = patient('c2', { recall_due: null });
    const crownSharedA = patient('c3', { phone: '+16025559003', recall_due: null });
    const crownSharedB = patient('c4', { phone: '+16025559003', recall_due: null });
    const withCrowns = ctx({
      time: '19:59',
      patients: [crownSharedA, crownSharedB, vaP, ...patients.slice(0, 3), crown, crownLone],
      plans: [crownPlan('c1', 'D2391'), crownPlan('c3'), crownPlan('g5'), crownPlan('c2', 'D2740'), crownPlan('g1')],
    });
    expect(keys(withCrowns).filter((k) => k.startsWith('crown'))).toEqual([]);
    expect(keys({ ...withCrowns, now: at('20:00') }).filter((k) => k.startsWith('crown'))).toEqual([]);
    const crownDue = dueReplies({ ...withCrowns, now: at('20:15') }, new Set());
    // c1's item is a filling, c3 shares a number, g5 is VA: c2 is the one, and the text is the contract's.
    expect(crownDue.map((r) => [r.key, r.body, r.from])).toEqual([['crown_question:c2', 'Is there any way to do a payment plan for the crown?', crownLone.phone]]);
    // With only a shared number to choose from, the first such patient texts.
    const sharedOnly = { ...withCrowns, now: at('20:15'), patients: [crownSharedA, crownSharedB] };
    expect(keys(sharedOnly).filter((k) => k.startsWith('crown'))).toEqual(['crown_question:c3']);
    // A patient the practice texted who has a proposed crown is asked 25 minutes after, without waiting for 20:15.
    const messaged = ctx({ time: '18:24', patients: [crownLone, crownSharedA], plans: [crownPlan('c2')], messages: [msg(crownLone, '18:00')] });
    expect(keys(messaged).filter((k) => k.startsWith('crown'))).toEqual([]);
    expect(keys({ ...messaged, now: at('18:25') }).filter((k) => k.startsWith('crown'))).toEqual(['crown_question:c2']);
    // A text after 20:00 is too late to count: the fallback picks.
    const late = ctx({ time: '20:15', patients: [crownLone, crownSharedA], plans: [crownPlan('c2'), crownPlan('c3')], messages: [msg(crownSharedA, '20:05')] });
    expect(keys(late).filter((k) => k.startsWith('crown'))).toEqual(['crown_question:c2']);
    // The recall rules used c2 already: the crown question moves to the next patient, and never takes a second rule's patient.
    const used = ctx({ time: '20:15', patients: [crownLone, crownSharedA], plans: [crownPlan('c2'), crownPlan('c3')], fired: new Set(['recall_yes_1:c2']) });
    expect(keys(used).filter((k) => k.startsWith('crown'))).toEqual(['crown_question:c3']);
  });

  it('the crown question still picks the first texted patient with a proposed crown, whatever workflow sent it', () => {
    n = 0;
    seq = 0;
    const k1 = patient('k1', { recall_due: null });
    const k2 = patient('k2', { recall_due: null });
    // k1 was texted at 18:00 by another workflow, k2 at 18:10 by Recall: k1 is first, so k1 is asked, 25 minutes after its text.
    const messages = [msg(k1, '18:00'), msg(k2, '18:10')];
    const c = ctx({ time: '18:24', patients: [k1, k2], plans: [crownPlan('k1'), crownPlan('k2')], messages, recall_refs: new Set([messages[1]?.client_ref as string]) });
    expect(keys(c).filter((k) => k.startsWith('crown'))).toEqual([]);
    const due = dueReplies({ ...c, now: at('18:25') }, new Set()).filter((r) => ruleOf(r.key) === 'crown_question');
    expect(due.map((r) => [r.key, r.at.toISOString()])).toEqual([['crown_question:k1', at('18:25').toISOString()]]);
    // Nobody was texted by Recall: the crown rule still goes by the texts the practice sent.
    expect(keys({ ...c, now: at('18:25'), recall_refs: new Set() }).filter((k) => k.startsWith('crown'))).toEqual(['crown_question:k1']);
  });
});
