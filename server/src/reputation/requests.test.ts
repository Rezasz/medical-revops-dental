import { afterEach, describe, expect, it } from 'vitest';
import { addCrmPatient, freezeClock, makeDeps, seedAgent, testCadence, tmpDb, type TmpDb } from '../../test/helpers.js';
import type { CadenceSettings } from '../contracts.js';
import { recordInbound } from '../conversations/core.js';
import type { Db } from '../db/index.js';
import type { ReviewPlatformInfo } from '../integrations/contracts/reviews.js';
import { AUDIENCES } from '../workflows/audiences.js';
import { startRun } from '../workflows/runs.js';
import { getWorkflow, insertWorkflow, seedWorkflows } from '../workflows/store.js';
import { checkCadenceSettings } from '../workflows/templates.js';
import type { RunRecord } from '../workflows/types.js';
import { getReviewLinkSettings, REVIEW_REQUESTS_SEED, reviewLinkFor, saveReviewLinkSettings, visitCompletedAudience } from './requests.js';
import { storeReviewPage, upsertPlatforms } from './store.js';

// Tuesday 2026-11-10 at 10:00 in Phoenix (UTC-7, no daylight time).
const NOW_ISO = '2026-11-10T17:00:00.000Z';
const NOW = new Date(NOW_ISO);
const DAY = 86_400_000;

let restore: (() => void) | null = null;
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
  restore?.();
  restore = null;
});

function open(): Db {
  restore = freezeClock(NOW_ISO);
  const t: TmpDb = tmpDb();
  cleanups.push(() => t.cleanup());
  return t.db;
}

let seq = 0;
function patient(db: Db, id: string, o: { dob?: string; status?: 'active' | 'inactive'; first_name?: string; language?: 'en' | 'es' } = {}): void {
  seq += 1;
  addCrmPatient(db, { id, phone: `+1602555${String(1000 + seq).slice(-4)}`, status: o.status ?? 'active', first_name: o.first_name ?? 'Quill', preferred_language: o.language ?? 'en' });
  if (o.dob) db.prepare('UPDATE crm_patients SET date_of_birth = ? WHERE id = ?').run(o.dob, id);
}
function visit(db: Db, patientId: string, o: { id: string; date: string; end: string; status?: string }): void {
  db.prepare(
    `INSERT INTO crm_appointments (id, patient_id, provider_id, date, start, end, type, procedures, status, booked_by, pms_updated_at, synced_at)
     VALUES (?, ?, 'pr_test', ?, '08:00', ?, 'prophy', '[]', ?, 'staff', '2026-11-01T00:00:00.000Z', ?)`,
  ).run(o.id, patientId, o.date, o.end, o.status ?? 'completed', NOW_ISO);
}
const refs = (db: Db, params: Record<string, unknown> = {}, at: Date = NOW): string[] =>
  visitCompletedAudience.members(db, visitCompletedAudience.parse(params), at).map((m) => m.audience_ref);

const platform = (key: ReviewPlatformInfo['key'], over: Partial<ReviewPlatformInfo> = {}): ReviewPlatformInfo => ({
  key,
  name: key[0]!.toUpperCase() + key.slice(1),
  connected: true,
  rating: 4.8,
  review_count: 12,
  public_url: `https://reviews.example.test/${key}`,
  review_url: `https://reviews.example.test/${key}/write`,
  ...over,
});

function runOf(patientId: string, id: number, over: Partial<RunRecord> = {}): RunRecord {
  return {
    id,
    workflow_id: 1,
    workflow_key: 'review_requests',
    subject_kind: 'patient',
    subject_id: patientId,
    patient_id: patientId,
    conversation_id: null,
    audience_ref: 'appt:v_1',
    anchor: '2026-11-10T16:00:00.000Z',
    state: 'active',
    created_at: NOW_ISO,
    last_sent_at: null,
    ended_at: null,
    ...over,
  };
}

describe('the visit_completed audience', () => {
  it('members are adults with a completed visit in the lookback, once per every_days', () => {
    const db = open();
    // The window is [now - 48 h, now] on the visit's end, in the practice's zone: 10:00 on the 8th to 10:00 today.
    patient(db, 'p_recent');
    visit(db, 'p_recent', { id: 'v_recent', date: '2026-11-10', end: '09:00' });
    patient(db, 'p_now');
    visit(db, 'p_now', { id: 'v_now', date: '2026-11-10', end: '10:00' });
    patient(db, 'p_not_yet');
    visit(db, 'p_not_yet', { id: 'v_not_yet', date: '2026-11-10', end: '10:01' });
    patient(db, 'p_edge');
    visit(db, 'p_edge', { id: 'v_edge', date: '2026-11-08', end: '10:00' });
    patient(db, 'p_too_old');
    visit(db, 'p_too_old', { id: 'v_too_old', date: '2026-11-08', end: '09:59' });
    // Only a completed visit counts.
    for (const status of ['scheduled', 'confirmed', 'cancelled', 'no_show']) {
      patient(db, `p_${status}`);
      visit(db, `p_${status}`, { id: `v_${status}`, date: '2026-11-10', end: '09:00', status });
    }
    // Only an active patient.
    patient(db, 'p_inactive', { status: 'inactive' });
    visit(db, 'p_inactive', { id: 'v_inactive', date: '2026-11-10', end: '09:00' });
    // Only 18 or older on the practice day.
    patient(db, 'p_18_today', { dob: '2008-11-10' });
    visit(db, 'p_18_today', { id: 'v_18_today', date: '2026-11-10', end: '09:00' });
    patient(db, 'p_18_tomorrow', { dob: '2008-11-11' });
    visit(db, 'p_18_tomorrow', { id: 'v_18_tomorrow', date: '2026-11-10', end: '09:00' });
    patient(db, 'p_child', { dob: '2015-03-02' });
    visit(db, 'p_child', { id: 'v_child', date: '2026-11-10', end: '09:00' });

    // Latest visit first, then by appointment id.
    expect(refs(db)).toEqual(['appt:v_now', 'appt:v_18_today', 'appt:v_recent', 'appt:v_edge']);

    // The lookback is a parameter: 6 hours reaches back to 04:00 today, 168 hours (7 days) to the 3rd.
    expect(refs(db, { lookback_hours: 6 })).toEqual(['appt:v_now', 'appt:v_18_today', 'appt:v_recent']);
    patient(db, 'p_week');
    visit(db, 'p_week', { id: 'v_week', date: '2026-11-03', end: '10:00' });
    patient(db, 'p_past_week');
    visit(db, 'p_past_week', { id: 'v_past_week', date: '2026-11-03', end: '09:59' });
    expect(refs(db, { lookback_hours: 168 })).toEqual(['appt:v_now', 'appt:v_18_today', 'appt:v_recent', 'appt:v_edge', 'appt:v_too_old', 'appt:v_week']);

    // A member carries the visit as its episode and its end as the anchor, with the mirror's name and language.
    patient(db, 'p_es', { first_name: 'Orla', language: 'es' });
    visit(db, 'p_es', { id: 'v_es', date: '2026-11-10', end: '09:30' });
    const es = visitCompletedAudience.members(db, visitCompletedAudience.parse({}), NOW).find((m) => m.subject_id === 'p_es');
    expect(es).toMatchObject({ subject_id: 'p_es', patient_id: 'p_es', conversation_id: null, audience_ref: 'appt:v_es', anchor: '2026-11-10T16:30:00.000Z', first_name: 'Orla', language: 'es' });
    // The engine orders by rank, so the latest visit ranks first.
    const ranked = visitCompletedAudience.members(db, visitCompletedAudience.parse({}), NOW);
    expect(ranked.map((m) => m.rank)).toEqual([...ranked.map((m) => m.rank)].sort((a, b) => a - b));
    expect(new Set(ranked.map((m) => m.rank)).size).toBeGreaterThan(1);

    // Once per patient: the latest visit of two is the member.
    patient(db, 'p_two');
    visit(db, 'p_two', { id: 'v_two_early', date: '2026-11-09', end: '09:00' });
    visit(db, 'p_two', { id: 'v_two_late', date: '2026-11-10', end: '08:30' });
    const two = refs(db).filter((r) => r.startsWith('appt:v_two'));
    expect(two).toEqual(['appt:v_two_late']);

    // Once per every_days: a run of a review workflow that started inside the period keeps the patient out.
    const wf = insertWorkflow(db, { key: 'wf_review', name: 'Review', description: '', pattern: 'cadence', kind: 'review', status: 'on', seeded: false, banner: null }, testCadence(), { kind: 'system' });
    const recall = insertWorkflow(db, { key: 'wf_recall', name: 'Recall', description: '', pattern: 'cadence', kind: 'recall', status: 'on', seeded: false, banner: null }, testCadence(), { kind: 'system' });
    const start = { step_id: 's1', due_at: NOW, passed_offset: null };
    const member = (id: string) => ({ subject_id: id, patient_id: id, conversation_id: null, audience_ref: `appt:old_${id}`, anchor: '2026-01-01T00:00:00.000Z', rank: 0, first_name: null, language: null });
    startRun(db, wf.id, 'patient', member('p_now'), start, new Date(NOW.getTime() - 179 * DAY));
    startRun(db, wf.id, 'patient', member('p_recent'), start, new Date(NOW.getTime() - 181 * DAY));
    // Another kind of workflow's run is not a review request.
    startRun(db, recall.id, 'patient', member('p_edge'), start, new Date(NOW.getTime() - 5 * DAY));
    const after = refs(db);
    expect(after).not.toContain('appt:v_now');
    expect(after).toContain('appt:v_recent');
    expect(after).toContain('appt:v_edge');
    // `every_days` is the period: 30 days frees the patient whose run started 179 days ago.
    expect(refs(db, { every_days: 30 })).toContain('appt:v_now');
    expect(refs(db, { every_days: 365 })).not.toContain('appt:v_recent');
  });

  it('reads the visit and the patient in practice time, never the server\'s', () => {
    const db = open();
    // 19:00 in Phoenix on the 10th is 02:00 UTC on the 11th: the practice day is still the 10th.
    const evening = new Date('2026-11-11T02:00:00.000Z');
    patient(db, 'p_18_tomorrow', { dob: '2008-11-11' });
    visit(db, 'p_18_tomorrow', { id: 'v_18_tomorrow', date: '2026-11-10', end: '18:00' });
    patient(db, 'p_18_today', { dob: '2008-11-10' });
    visit(db, 'p_18_today', { id: 'v_18_today', date: '2026-11-10', end: '18:00' });
    expect(refs(db, {}, evening)).toEqual(['appt:v_18_today']);
    // 04:30 today in Phoenix is 11:30 UTC, 5.5 hours before now: inside a 6-hour lookback. Read as UTC it would be
    // 21:30 the evening before, and outside it. 04:00 is the 6-hour edge; 03:59 is outside.
    patient(db, 'p_mid');
    visit(db, 'p_mid', { id: 'v_mid', date: '2026-11-10', end: '04:30' });
    patient(db, 'p_edge');
    visit(db, 'p_edge', { id: 'v_edge', date: '2026-11-10', end: '04:00' });
    patient(db, 'p_past_edge');
    visit(db, 'p_past_edge', { id: 'v_past_edge', date: '2026-11-10', end: '03:59' });
    expect(refs(db, { lookback_hours: 6 })).toEqual(['appt:v_mid', 'appt:v_edge']);
  });

  it('is capped at 5000 members and its params are bounded', () => {
    const db = open();
    const addP = db.prepare(
      `INSERT INTO crm_patients (id, first_name, last_name, date_of_birth, phone, email, household_id, preferred_channel, preferred_language, contact_sms, contact_email,
         contact_phone, insurance_carrier, insurance_plan_type, insurance_member_last4, recall_type, recall_due, last_visit, medical_alert, status, pms_created_at,
         pms_updated_at, open_treatment_count, open_treatment_cents, search, synced_at)
       VALUES (?, 'Quill', 'Testperson', '1980-01-01', NULL, NULL, NULL, 'sms', 'en', 1, 1, 1, NULL, NULL, NULL, NULL, NULL, NULL, 0, 'active', ?, ?, 0, 0, '', ?)`,
    );
    db.transaction(() => {
      for (let i = 0; i < 5010; i += 1) {
        addP.run(`p_bulk_${i}`, NOW_ISO, NOW_ISO, NOW_ISO);
        visit(db, `p_bulk_${i}`, { id: `v_bulk_${i}`, date: '2026-11-10', end: '09:00' });
      }
    })();
    expect(refs(db)).toHaveLength(5000);

    expect(visitCompletedAudience.parse({})).toEqual({ lookback_hours: 48, every_days: 180 });
    expect(visitCompletedAudience.parse({ lookback_hours: 6, every_days: 30 })).toEqual({ lookback_hours: 6, every_days: 30 });
    expect(visitCompletedAudience.parse({ lookback_hours: 168, every_days: 365 })).toEqual({ lookback_hours: 168, every_days: 365 });
    for (const bad of [{ lookback_hours: 5 }, { lookback_hours: 169 }, { every_days: 29 }, { every_days: 366 }, { lookback_hours: 48.5 }, { rating: 1 }]) {
      expect(() => visitCompletedAudience.parse(bad), JSON.stringify(bad)).toThrow();
    }
  });

  it('members ignore ratings, reviews, links, balances and complaints', () => {
    // Two databases with the same patients and visits. The second adds everything a gate could read: reviews of 1 and
    // 5 stars linked to patients, a balance, an open treatment plan and a complaint on a thread.
    const build = (extras: boolean): string[] => {
      const db = open();
      for (const id of ['p_a', 'p_b', 'p_c', 'p_d', 'p_e']) {
        patient(db, id);
        visit(db, id, { id: `v_${id.slice(2)}`, date: '2026-11-10', end: '09:00' });
      }
      if (extras) {
        const { added } = storeReviewPage(
          db,
          [
            { id: 'rv_low', seq: 1, platform: 'google', author: 'Pell T.', rating: 1, body: 'Not happy with the wait.', posted_at: '2026-11-10T16:30:00.000Z', reply: null },
            { id: 'rv_high', seq: 2, platform: 'yelp', author: 'Orla K.', rating: 5, body: 'Lovely visit.', posted_at: '2026-11-10T16:40:00.000Z', reply: null },
          ],
          2,
        );
        const staff = seedAgent(db, { first_name: 'Odo', last_name: 'Quarry' });
        const link = db.prepare('INSERT INTO review_links (review_id, patient_id, linked_by, linked_at) VALUES (?, ?, ?, ?)');
        link.run(added[0], 'p_a', staff.id, '2026-11-10T16:45:00.000Z');
        link.run(added[1], 'p_b', staff.id, '2026-11-10T16:46:00.000Z');
        db.prepare('INSERT INTO crm_balances (patient_id, as_of, total_cents, d0_30, d31_60, d61_90, d90_plus, synced_at) VALUES (?, ?, ?, ?, 0, 0, 0, ?)').run('p_c', '2026-11-10', 50_000, 50_000, NOW_ISO);
        db.prepare("INSERT INTO crm_treatment_plans (id, patient_id, created_on, status, items, synced_at) VALUES ('tp_1', 'p_d', '2026-10-01', 'proposed', '[]', ?)").run(NOW_ISO);
        const phone = db.prepare("SELECT phone FROM crm_patients WHERE id = 'p_e'").pluck().get() as string;
        recordInbound(db, { channel: 'sms', address: phone, body: 'I want to make a complaint about my visit.', provider_message_id: 'p-complaint' });
      }
      return refs(db);
    };
    const plain = build(false);
    const loaded = build(true);
    expect(plain).toEqual(['appt:v_a', 'appt:v_b', 'appt:v_c', 'appt:v_d', 'appt:v_e']);
    expect(loaded).toEqual(plain);
  });
});

describe('the review link', () => {
  it('rotation picks by run id; with rotation off, the first platform', async () => {
    const { deps, tmp } = makeDeps();
    cleanups.push(() => tmp.cleanup());
    const db = deps.db;
    expect(getReviewLinkSettings(db)).toEqual({ platforms: ['google'], rotate: false });
    upsertPlatforms(db, [platform('google'), platform('yelp'), platform('facebook'), platform('zocdoc')]);

    saveReviewLinkSettings(db, { platforms: ['google', 'yelp', 'facebook'], rotate: true });
    expect(getReviewLinkSettings(db)).toEqual({ platforms: ['google', 'yelp', 'facebook'], rotate: true });
    const picked = [1, 2, 3, 4, 5, 6].map((id) => reviewLinkFor(db, id));
    expect(picked).toEqual([
      { platform: 'yelp', url: 'https://reviews.example.test/yelp/write' },
      { platform: 'facebook', url: 'https://reviews.example.test/facebook/write' },
      { platform: 'google', url: 'https://reviews.example.test/google/write' },
      { platform: 'yelp', url: 'https://reviews.example.test/yelp/write' },
      { platform: 'facebook', url: 'https://reviews.example.test/facebook/write' },
      { platform: 'google', url: 'https://reviews.example.test/google/write' },
    ]);

    // The audience's field is the same pick, by the run's id and never by who the patient is.
    const signal = new AbortController().signal;
    const values = async (run: RunRecord): Promise<string | undefined> => (await visitCompletedAudience.fieldValues?.(deps, run, signal))?.review_link;
    expect(await Promise.all([1, 2, 3].map((id) => values(runOf('p_same', id))))).toEqual([
      'https://reviews.example.test/yelp/write',
      'https://reviews.example.test/facebook/write',
      'https://reviews.example.test/google/write',
    ]);
    // The same run id for three different patients: the same link.
    expect(await Promise.all(['p_x', 'p_y', 'p_z'].map((p) => values(runOf(p, 2))))).toEqual(Array(3).fill('https://reviews.example.test/facebook/write'));

    saveReviewLinkSettings(db, { platforms: ['yelp', 'google'], rotate: false });
    expect(await Promise.all([1, 2, 3].map((id) => values(runOf('p_same', id))))).toEqual(Array(3).fill('https://reviews.example.test/yelp/write'));
    expect(reviewLinkFor(db, 2)).toEqual({ platform: 'yelp', url: 'https://reviews.example.test/yelp/write' });
  });

  it('review_link is unavailable with no connected platform', async () => {
    const { deps, tmp } = makeDeps();
    cleanups.push(() => tmp.cleanup());
    const db = deps.db;
    const signal = new AbortController().signal;
    const unavailable = (): string[] => visitCompletedAudience.unavailableFields?.(deps) ?? [];
    const fieldValues = (): Promise<Record<string, string>> | undefined => visitCompletedAudience.fieldValues?.(deps, runOf('p_1', 1), signal);

    // No platform known at all.
    expect(unavailable()).toEqual(['review_link']);
    expect(reviewLinkFor(db, 1)).toBeNull();
    await expect(fieldValues()).rejects.toThrow();

    // Saved, but not connected; or connected without a review_url; or connected but not in the saved links.
    upsertPlatforms(db, [platform('google', { connected: false }), platform('yelp', { review_url: null }), platform('facebook')]);
    saveReviewLinkSettings(db, { platforms: ['google', 'yelp'], rotate: false });
    expect(unavailable()).toEqual(['review_link']);
    expect(reviewLinkFor(db, 1)).toBeNull();
    await expect(fieldValues()).rejects.toThrow();

    // A connected platform with a review_url in the saved links.
    saveReviewLinkSettings(db, { platforms: ['google', 'facebook'], rotate: false });
    expect(unavailable()).toEqual([]);
    expect(reviewLinkFor(db, 1)).toEqual({ platform: 'facebook', url: 'https://reviews.example.test/facebook/write' });
    await expect(fieldValues()).resolves.toEqual({ review_link: 'https://reviews.example.test/facebook/write' });

    // The error names no link and no patient.
    saveReviewLinkSettings(db, { platforms: ['yelp'], rotate: false });
    const err = await (fieldValues() as Promise<unknown>).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(String((err as Error).message)).not.toMatch(/https?:|p_1/);
  });

  it('the goal is met only by a staff link made after the run started', () => {
    const db = open();
    patient(db, 'p_goal');
    patient(db, 'p_other');
    const { added } = storeReviewPage(
      db,
      [
        { id: 'rv_1', seq: 1, platform: 'google', author: 'Pell T.', rating: 4, body: 'Good.', posted_at: '2026-11-10T16:00:00.000Z', reply: null },
        { id: 'rv_2', seq: 2, platform: 'google', author: 'Orla K.', rating: 5, body: 'Great.', posted_at: '2026-11-10T16:10:00.000Z', reply: null },
        { id: 'rv_3', seq: 3, platform: 'yelp', author: 'Vik R.', rating: 5, body: 'Great too.', posted_at: '2026-11-10T16:20:00.000Z', reply: null },
      ],
      3,
    );
    const staff = seedAgent(db, { first_name: 'Odo', last_name: 'Quarry' });
    const link = (review: number | undefined, patientId: string, at: string): void => {
      db.prepare('INSERT INTO review_links (review_id, patient_id, linked_by, linked_at) VALUES (?, ?, ?, ?)').run(review, patientId, staff.id, at);
    };
    const run = runOf('p_goal', 7, { created_at: '2026-11-10T16:30:00.000Z' });

    // A review nobody linked, however fresh, is no goal: the app never infers one.
    expect(visitCompletedAudience.goalMet(db, run, NOW)).toBeNull();
    // A link made before the run started, and one made for another patient after it.
    link(added[0], 'p_goal', '2026-11-10T16:29:59.000Z');
    link(added[1], 'p_other', '2026-11-10T16:45:00.000Z');
    expect(visitCompletedAudience.goalMet(db, run, NOW)).toBeNull();
    // A link for this patient after the run started.
    link(added[2], 'p_goal', '2026-11-10T16:50:00.000Z');
    expect(visitCompletedAudience.goalMet(db, run, NOW)).toEqual({ ref: `review:${added[2]}`, at: '2026-11-10T16:50:00.000Z' });
  });

  it('a visit still completed still matches; one Dentrix changed does not', () => {
    const db = open();
    patient(db, 'p_1');
    visit(db, 'p_1', { id: 'v_1', date: '2026-11-10', end: '09:00' });
    const params = visitCompletedAudience.parse({});
    const run = runOf('p_1', 1, { audience_ref: 'appt:v_1' });
    expect(visitCompletedAudience.stillMatches(db, params, run, NOW)).toBe(true);
    db.prepare("UPDATE crm_appointments SET status = 'cancelled' WHERE id = 'v_1'").run();
    expect(visitCompletedAudience.stillMatches(db, params, run, NOW)).toBe(false);
    db.prepare("UPDATE crm_appointments SET status = 'completed', patient_id = 'p_other' WHERE id = 'v_1'").run();
    expect(visitCompletedAudience.stillMatches(db, params, run, NOW)).toBe(false);
  });
});

describe('the review_requests seed', () => {
  it('the seed is off with the Doctible banner, and its templates pass FD-44\'s template checks', () => {
    const db = open();
    expect(REVIEW_REQUESTS_SEED).toMatchObject({
      key: 'review_requests',
      name: 'Review requests',
      pattern: 'cadence',
      kind: 'review',
      on_in_atlantic: false,
      banner: "Doctible already sends review requests for this practice. Turn this on only after Doctible's are switched off, so no patient gets two.",
    });
    const s = REVIEW_REQUESTS_SEED.settings as CadenceSettings;
    expect(s.audience).toEqual({ key: 'visit_completed', params: { lookback_hours: 48, every_days: 180 } });
    expect(s.exit_on).toEqual(['replied', 'review_left']);
    expect(s.on_exhausted).toBeNull();
    expect(s.daily_cap).toBe(60);
    expect(s.steps).toEqual([
      {
        id: 's1',
        timing: { hours: 2 },
        kind: 'message',
        channel: 'preferred',
        subject: 'How was your visit to {practice_name}?',
        template:
          'Hi {first_name}, thank you for visiting {practice_name} today. If you have a minute, a review helps others find us: {review_link} Or just reply to this message to tell us privately how we did. Reply STOP to opt out.',
        template_es:
          'Hola {first_name}, gracias por visitar {practice_name} hoy. Si tiene un minuto, una reseña ayuda a otros a encontrarnos: {review_link} O responda a este mensaje para contarnos en privado cómo nos fue. Responda STOP para no recibir más mensajes.',
      },
      {
        id: 's2',
        timing: { hours: 72 },
        kind: 'message',
        channel: 'preferred',
        subject: 'A quick reminder from {practice_name}',
        template:
          'A quick reminder from {practice_name}: if you have a minute, a review helps others find us: {review_link} Or just reply to this message to tell us privately how we did. Reply STOP to opt out.',
        template_es:
          'Un breve recordatorio de {practice_name}: si tiene un minuto, una reseña ayuda a otros a encontrarnos: {review_link} O responda a este mensaje para contarnos en privado cómo nos fue. Responda STOP para no recibir más mensajes.',
      },
    ]);
    // Nothing in the steps asks for a rating.
    expect(JSON.stringify(s)).not.toMatch(/rating|\bstars?\b|rate us/i);

    // FD-44's checks: STOP, the guardrails, the fields and the length, with the audience registered.
    const checked = checkCadenceSettings(db, REVIEW_REQUESTS_SEED.settings, AUDIENCES);
    expect(checked.audience.key).toBe('visit_completed');
    expect(AUDIENCES.filter((a) => a.key === 'visit_completed')).toEqual([visitCompletedAudience]);
    expect(visitCompletedAudience).toMatchObject({ kind: 'review', subject: 'patient', anchor: 'instant', goal: 'review_left', reply_scenario: 'review_feedback', fields: ['review_link'] });
    expect(visitCompletedAudience.excludes_active).toBeUndefined();
    // A text with an unknown field or no STOP is still refused, so the check above is the real one.
    expect(() => checkCadenceSettings(db, { ...s, steps: [{ ...s.steps[0], template: 'Hi {first_name}, {review_url}. Reply STOP to opt out.' }] }, AUDIENCES)).toThrow();

    // Written once, off, with the banner.
    expect(seedWorkflows(db, 'atlantic', [REVIEW_REQUESTS_SEED])).toEqual({ written: ['review_requests'], skipped: [] });
    expect(getWorkflow(db, 'review_requests')).toMatchObject({ status: 'off', kind: 'review', pattern: 'cadence' });
  });
});
