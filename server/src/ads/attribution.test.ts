// FD-73's attribution (D14) on a real database: FD-67's attributions, FD-69's holds, the conversations' visit_booked
// events and FD-18's appointment mirror, written here row by row as their own stages write them. Read-time only.
import { afterEach, describe, expect, it } from 'vitest';
import { tmpDb, type TmpDb } from '../../test/helpers.js';
import { addEvent, openPatientConversation } from '../conversations/core.js';
import type { Db } from '../db/core.js';
import { bookedByCampaign, campaignCode } from './attribution.js';

const ORIGIN = 'https://www.atlanticdental.example';
const SEARCH = { id: 'ad_0001', final_url: `${ORIGIN}/emergency?utm_source=google&utm_medium=cpc&utm_campaign=mr_abcdefghij` };
const META = { id: 'ad_0004', final_url: `${ORIGIN}/invisalign?utm_source=meta&utm_medium=paid_social&utm_campaign=mr_klmnopqrst` };
const CAMPAIGNS = [SEARCH, META];
// November in Phoenix (UTC−7).
const FROM = new Date('2026-11-01T07:00:00.000Z');
const TO = new Date('2026-12-01T07:00:00.000Z');
const T = Date.parse('2026-11-05T17:00:00.000Z');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const iso = (ms: number): string => new Date(ms).toISOString();
const SYSTEM = { kind: 'system' } as const;

let t: TmpDb | null = null;
afterEach(() => {
  t?.cleanup();
  t = null;
});

function open(): Db {
  t = tmpDb();
  return t.db;
}

let seq = 0;
function conv(db: Db): number {
  seq += 1;
  return openPatientConversation(db, { channel: 'sms', address: `+160255501${String(seq % 100).padStart(2, '0')}` }, SYSTEM).conversation.id;
}
function touch(db: Db, o: { source: 'chat' | 'form' | 'booking' | 'ad_lead'; conversation: number; utm: string; at: number; ref?: string }): number {
  return Number(
    db
      .prepare('INSERT INTO attributions (source, conversation_id, ref, page_id, utm_source, utm_medium, utm_campaign, click_id, created_at) VALUES (?, ?, ?, NULL, ?, ?, ?, NULL, ?)')
      .run(o.source, o.conversation, o.ref ?? null, 'google', 'cpc', o.utm, iso(o.at)).lastInsertRowid,
  );
}
function booked(db: Db, conversation: number, appointment: string, at: number, rescheduled = false): void {
  addEvent(db, conversation, 'visit_booked', { appointment_id: appointment, rescheduled, via: 'assistant' }, SYSTEM, iso(at));
}
function appointment(db: Db, id: string, patient: string, status = 'scheduled'): void {
  db.prepare(
    `INSERT INTO crm_appointments (id, patient_id, provider_id, date, start, end, type, procedures, status, booked_by, pms_updated_at, synced_at)
     VALUES (?, ?, 'prov_1', '2026-11-20', '09:00', '10:00', 'new_patient', '[]', ?, 'online', ?, ?)`,
  ).run(id, patient, status, iso(T), iso(T));
}
function hold(db: Db, conversation: number, o: { state: string; appointment: string | null; created: number; closed: number | null }): number {
  return Number(
    db
      .prepare(
        `INSERT INTO booking_holds (public_id, state, source, type, date, start, end, provider_id, conversation_id, appointment_id, created_at, expires_at, closed_at)
         VALUES (?, ?, 'site', 'new_patient', '2026-11-20', '09:00', '10:00', 'prov_1', ?, ?, ?, ?, ?)`,
      )
      .run(`bh_t${++seq}`, o.state, conversation, o.appointment, iso(o.created), iso(o.created + 10 * 60_000), o.closed === null ? null : iso(o.closed)).lastInsertRowid,
  );
}
const totalChanges = (db: Db): number => db.prepare('SELECT total_changes()').pluck().get() as number;
const result = (db: Db, from = FROM, to = TO) => Object.fromEntries(bookedByCampaign(db, CAMPAIGNS, from, to));

describe('attribution', () => {
  it('a booking via a site form, chat or hold counts for the campaign in its UTM', () => {
    const db = open();
    expect(campaignCode(SEARCH.final_url)).toBe('mr_abcdefghij');
    expect(campaignCode(`${ORIGIN}/`)).toBeNull();
    expect(campaignCode('not a url')).toBeNull();
    expect(campaignCode(`${ORIGIN}/?utm_campaign=${encodeURIComponent('<script>')}`)).toBeNull();

    // A form and a chat by the Search campaign's code, each booked a few days later.
    const form = conv(db);
    touch(db, { source: 'form', conversation: form, utm: 'mr_abcdefghij', at: T });
    booked(db, form, 'apt_a1', T + 2 * DAY);
    appointment(db, 'apt_a1', 'pat_1');
    const chat = conv(db);
    touch(db, { source: 'chat', conversation: chat, utm: 'mr_abcdefghij', at: T + HOUR });
    booked(db, chat, 'apt_a2', T + DAY);
    appointment(db, 'apt_a2', 'pat_2', 'completed');
    // A Search lead that never booked still counts as a lead.
    touch(db, { source: 'form', conversation: conv(db), utm: 'mr_abcdefghij', at: T + 3 * HOUR });

    // A hold booked online from the Meta campaign's code; the hold, not the event, names the appointment.
    const online = conv(db);
    const h = hold(db, online, { state: 'booked', appointment: 'apt_a3', created: T, closed: T + 5 * 60_000 });
    touch(db, { source: 'booking', conversation: online, utm: 'mr_klmnopqrst', at: T, ref: String(h) });
    appointment(db, 'apt_a3', 'pat_3', 'confirmed');
    // An ad lead by the Meta campaign's id, booked by the same patient: one booked patient, two appointments.
    const lead = conv(db);
    touch(db, { source: 'ad_lead', conversation: lead, utm: 'ad_0004', at: T + 2 * HOUR });
    booked(db, lead, 'apt_a4', T + 3 * DAY);
    appointment(db, 'apt_a4', 'pat_3');
    // A touch from something else is no campaign's.
    const flyer = conv(db);
    touch(db, { source: 'form', conversation: flyer, utm: 'spring_flyer', at: T });
    booked(db, flyer, 'apt_a5', T + DAY);
    appointment(db, 'apt_a5', 'pat_5');

    const before = totalChanges(db);
    expect(result(db)).toEqual({
      ad_0001: { leads: 3, booked: 2, appointment_ids: ['apt_a1', 'apt_a2'] },
      ad_0004: { leads: 2, booked: 1, appointment_ids: ['apt_a3', 'apt_a4'] },
    });
    // Read-time: nothing is written.
    expect(totalChanges(db)).toBe(before);
    // October holds none of it.
    expect(result(db, new Date('2026-10-01T07:00:00.000Z'), FROM)).toEqual({
      ad_0001: { leads: 0, booked: 0, appointment_ids: [] },
      ad_0004: { leads: 0, booked: 0, appointment_ids: [] },
    });
  });

  it('a lead booked on day 31, a rescheduled visit, or a cancelled appointment does not count', () => {
    const db = open();
    const wide = (): ReturnType<typeof result> => result(db, FROM, new Date('2027-01-01T07:00:00.000Z'));
    // Day 30 counts; a day later does not.
    const day30 = conv(db);
    touch(db, { source: 'form', conversation: day30, utm: 'mr_abcdefghij', at: T });
    booked(db, day30, 'apt_b1', T + 30 * DAY - 60_000);
    appointment(db, 'apt_b1', 'pat_1');
    const day31 = conv(db);
    touch(db, { source: 'form', conversation: day31, utm: 'mr_abcdefghij', at: T });
    booked(db, day31, 'apt_b2', T + 30 * DAY + 60_000);
    appointment(db, 'apt_b2', 'pat_2');
    // A visit moved, not booked.
    const moved = conv(db);
    touch(db, { source: 'chat', conversation: moved, utm: 'mr_abcdefghij', at: T });
    booked(db, moved, 'apt_b3', T + DAY, true);
    appointment(db, 'apt_b3', 'pat_3');
    // Booked, then cancelled in Dentrix; another that Dentrix never had.
    const cancelled = conv(db);
    touch(db, { source: 'ad_lead', conversation: cancelled, utm: 'ad_0004', at: T });
    booked(db, cancelled, 'apt_b4', T + DAY);
    appointment(db, 'apt_b4', 'pat_4', 'cancelled');
    const unknown = conv(db);
    touch(db, { source: 'ad_lead', conversation: unknown, utm: 'ad_0004', at: T });
    booked(db, unknown, 'apt_b5', T + DAY);
    // A hold that expired, and one booked but missed.
    const expired = conv(db);
    const h1 = hold(db, expired, { state: 'expired', appointment: null, created: T, closed: T + 10 * 60_000 });
    touch(db, { source: 'booking', conversation: expired, utm: 'mr_klmnopqrst', at: T, ref: String(h1) });
    const missed = conv(db);
    const h2 = hold(db, missed, { state: 'booked', appointment: 'apt_b6', created: T, closed: T + 60_000 });
    touch(db, { source: 'booking', conversation: missed, utm: 'mr_klmnopqrst', at: T, ref: String(h2) });
    appointment(db, 'apt_b6', 'pat_6', 'no_show');
    // A booking before the touch is not the touch's.
    const earlier = conv(db);
    booked(db, earlier, 'apt_b7', T - HOUR);
    appointment(db, 'apt_b7', 'pat_7');
    touch(db, { source: 'form', conversation: earlier, utm: 'mr_abcdefghij', at: T });

    expect(wide()).toEqual({
      ad_0001: { leads: 4, booked: 1, appointment_ids: ['apt_b1'] },
      ad_0004: { leads: 4, booked: 0, appointment_ids: [] },
    });
  });

  it('one appointment counts once, for the latest touch', () => {
    const db = open();
    // An ad lead (Meta), then a chat (Search) on the same thread, then the booking: Search's. A touch after it is not.
    const thread = conv(db);
    touch(db, { source: 'ad_lead', conversation: thread, utm: 'ad_0004', at: T });
    touch(db, { source: 'chat', conversation: thread, utm: 'mr_abcdefghij', at: T + HOUR });
    booked(db, thread, 'apt_c1', T + 2 * HOUR);
    touch(db, { source: 'chat', conversation: thread, utm: 'ad_0004', at: T + 3 * HOUR });
    appointment(db, 'apt_c1', 'pat_1');
    // A Search lead, then an online booking from Meta whose hold and event name one appointment: Meta's, once.
    const online = conv(db);
    touch(db, { source: 'form', conversation: online, utm: 'mr_abcdefghij', at: T });
    const h = hold(db, online, { state: 'booked', appointment: 'apt_c2', created: T + HOUR, closed: T + HOUR + 60_000 });
    touch(db, { source: 'booking', conversation: online, utm: 'mr_klmnopqrst', at: T + HOUR, ref: String(h) });
    booked(db, online, 'apt_c2', T + HOUR + 60_000);
    appointment(db, 'apt_c2', 'pat_2');

    expect(result(db)).toEqual({
      ad_0001: { leads: 2, booked: 1, appointment_ids: ['apt_c1'] },
      ad_0004: { leads: 2, booked: 1, appointment_ids: ['apt_c2'] },
    });
  });
});
