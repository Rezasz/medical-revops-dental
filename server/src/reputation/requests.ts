// Review requests (FD-71, spec §6.9, §7 pattern 1): one cadence on FD-44's engine that asks every patient the same way,
// after a completed visit, with the same text and the same public review link, and offers a private reply instead.
// There is no gating by construction: the audience reads the visit, the patient's age and status and earlier runs, and
// nothing else. It never reads a rating, a review, a complaint, a balance, a treatment or a conversation. The one read
// of `review_links` is the goal: a staff member's own pick (FD-70) is what ends a run, and the app never infers one.
// Logs and errors carry run ids and platform keys only, never a link.

import { z } from 'zod';
import { PRACTICE_TIME_ZONE, type CadenceSettings, type ReviewLinkSettings } from '../contracts.js';
import { parseJson, type Db } from '../db/core.js';
import { ReviewPlatform } from '../integrations/contracts/reviews.js';
import { localParts, zonedInstant } from '../lib/time.js';
import { monthsBefore, practiceDate } from '../workflows/audiences/dormant.js';
import type { AudienceDef, AudienceMember, WorkflowSeed } from '../workflows/types.js';

/** The audience is read at most this wide; the engine enrols 200 a tick anyway (workflows/types.ts `members`). */
const MEMBERS_MAX = 5000;
const REF = 'appt:';
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const ADULT_MONTHS = 18 * 12;

const paramsSchema = z.strictObject({
  lookback_hours: z.number().int().min(6).max(168).default(48),
  every_days: z.number().int().min(30).max(365).default(180),
});

interface MemberRow {
  id: string;
  date: string;
  end: string;
  patient_id: string;
  first_name: string | null;
  preferred_language: string | null;
}

// ───────────── the link settings ─────────────

export const REVIEW_LINKS_KEY = 'review_request.links';
const DEFAULT_LINKS: ReviewLinkSettings = { platforms: ['google'], rotate: false };

const distinct = (p: readonly string[]): boolean => new Set(p).size === p.length;
/** What the route accepts: 1–3 distinct platforms and the rotation flag. */
export const reviewLinkSettingsSchema = z.strictObject({ platforms: z.array(ReviewPlatform).min(1).max(3).refine(distinct), rotate: z.boolean() });
/** What is stored: the same, but empty once the last platform it named was disconnected (platforms.ts). */
const storedLinksSchema = z.strictObject({ platforms: z.array(ReviewPlatform).max(3).refine(distinct), rotate: z.boolean() });

export function getReviewLinkSettings(db: Db): ReviewLinkSettings {
  const raw = db.prepare('SELECT value FROM settings WHERE key = ?').pluck().get(REVIEW_LINKS_KEY) as string | undefined;
  const parsed = storedLinksSchema.safeParse(raw === undefined ? null : parseJson<unknown>(raw, null));
  return parsed.success ? parsed.data : { platforms: [...DEFAULT_LINKS.platforms], rotate: DEFAULT_LINKS.rotate };
}

export function saveReviewLinkSettings(db: Db, s: ReviewLinkSettings): void {
  const value = JSON.stringify(storedLinksSchema.parse(s));
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(REVIEW_LINKS_KEY, value);
}

/** The platforms a link can point at now: connected, with the review URL a patient writes on. */
export function linkablePlatforms(db: Db): Map<ReviewPlatform, string> {
  const rows = db.prepare('SELECT key, review_url FROM review_platforms WHERE connected = 1 AND review_url IS NOT NULL').all() as { key: ReviewPlatform; review_url: string }[];
  return new Map(rows.map((r) => [r.key, r.review_url]));
}

/**
 * The public link a run's message carries: the platform's own review URL, with no redirect, token or tracking. With
 * rotation on the platform is `platforms[runId % platforms.length]`, so it moves with send order and never with who the
 * patient is or how they might rate. A saved platform that is no longer connected is passed over; null with none left.
 */
export function reviewLinkFor(db: Db, runId: number): { platform: ReviewPlatform; url: string } | null {
  const s = getReviewLinkSettings(db);
  const urls = linkablePlatforms(db);
  const usable = s.platforms.filter((p) => urls.has(p));
  const platform = s.rotate ? usable[runId % usable.length] : usable[0];
  if (platform === undefined) return null;
  return { platform, url: urls.get(platform) as string };
}

/** Whether any saved link platform is connected with a review URL. */
export const hasReviewLink = (db: Db): boolean => reviewLinkFor(db, 0) !== null;

/** A send that has no link to carry. The message names nothing: the engine records the failure and nothing more. */
class ReviewLinkError extends Error {
  override name = 'ReviewLinkError';
}

// ───────────── the audience ─────────────

export const visitCompletedAudience: AudienceDef = {
  key: 'visit_completed',
  kind: 'review',
  label: 'Completed a visit',
  description: 'Adult patients whose visit finished in the last hours, asked once in a while for a public review.',
  subject: 'patient',
  anchor: 'instant',
  goal: 'review_left',
  reply_scenario: 'review_feedback',
  fields: ['review_link'],
  params: [
    { name: 'lookback_hours', label: 'Visit ended within', type: 'int', min: 6, max: 168, unit: 'hours', default: 48 },
    { name: 'every_days', label: 'Ask a patient at most once every', type: 'int', min: 30, max: 365, unit: 'days', default: 180 },
  ],
  parse: (raw) => paramsSchema.parse(raw),

  members(db: Db, params, now): AudienceMember[] {
    const p = paramsSchema.parse(params);
    const from = new Date(now.getTime() - p.lookback_hours * HOUR_MS);
    // The visit's end is the practice's wall-clock time on its date. The dates bound the read; the instants decide.
    const rows = db
      .prepare(
        `SELECT a.id, a.date, a."end" AS end, pt.id AS patient_id, pt.first_name, pt.preferred_language
           FROM crm_appointments a JOIN crm_patients pt ON pt.id = a.patient_id
          WHERE a.status = 'completed' AND a.date >= :from_date AND a.date <= :to_date
            AND pt.status = 'active' AND pt.date_of_birth <= :adult_born_by
            AND NOT EXISTS (
              SELECT 1 FROM workflow_runs r JOIN workflows w ON w.id = r.workflow_id
               WHERE r.patient_id = pt.id AND w.kind = 'review' AND r.created_at > :since)
          ORDER BY a.date DESC, a."end" DESC, a.id`,
      )
      .all({
        from_date: localParts(from, PRACTICE_TIME_ZONE).date,
        to_date: practiceDate(now),
        // 18 on the practice day: born on or before the same day 18 years ago (a 29 February birthday counts from 1 March).
        adult_born_by: monthsBefore(practiceDate(now), ADULT_MONTHS),
        since: new Date(now.getTime() - p.every_days * DAY_MS).toISOString(),
      }) as MemberRow[];
    const out: AudienceMember[] = [];
    const seen = new Set<string>();
    for (const r of rows) {
      if (out.length >= MEMBERS_MAX) break;
      if (seen.has(r.patient_id)) continue;
      const ended = zonedInstant(r.date, r.end, PRACTICE_TIME_ZONE);
      if (ended.getTime() < from.getTime() || ended.getTime() > now.getTime()) continue;
      seen.add(r.patient_id);
      out.push({
        subject_id: r.patient_id,
        patient_id: r.patient_id,
        conversation_id: null,
        audience_ref: `${REF}${r.id}`,
        anchor: ended.toISOString(),
        // The engine enrols by rank: the latest visit first.
        rank: -ended.getTime() / 1000,
        first_name: r.first_name,
        language: r.preferred_language,
      });
    }
    return out;
  },

  stillMatches(db, _params, run) {
    // Only the visit itself: the window is for enrolling, so a run whose send was held back past it goes on.
    return (
      db.prepare("SELECT 1 FROM crm_appointments WHERE id = :id AND patient_id = :patient AND status = 'completed'").get({ id: run.audience_ref.slice(REF.length), patient: run.subject_id }) !==
      undefined
    );
  },

  goalMet(db, run) {
    // A staff member's pick after the run started (FD-70's follow-up): strftime puts both stamps in one form.
    const row = db
      .prepare(
        `SELECT review_id, linked_at FROM review_links
          WHERE patient_id = :patient AND strftime('%Y-%m-%dT%H:%M:%fZ', linked_at) > strftime('%Y-%m-%dT%H:%M:%fZ', :created)
          ORDER BY linked_at, review_id LIMIT 1`,
      )
      .get({ patient: run.subject_id, created: run.created_at }) as { review_id: number; linked_at: string } | undefined;
    return row ? { ref: `review:${row.review_id}`, at: row.linked_at } : null;
  },

  async fieldValues(deps, run) {
    const link = reviewLinkFor(deps.db, run.id);
    if (link === null) throw new ReviewLinkError('no review link');
    return { review_link: link.url };
  },

  unavailableFields: (deps) => (hasReviewLink(deps.db) ? [] : ['review_link']),
};

// ───────────── the seed ─────────────

const OFFER_EN = 'a review helps others find us: {review_link} Or just reply to this message to tell us privately how we did. Reply STOP to opt out.';
const OFFER_ES =
  'una reseña ayuda a otros a encontrarnos: {review_link} O responda a este mensaje para contarnos en privado cómo nos fue. Responda STOP para no recibir más mensajes.';

const settings: CadenceSettings = {
  audience: { key: 'visit_completed', params: { lookback_hours: 48, every_days: 180 } },
  steps: [
    {
      id: 's1',
      timing: { hours: 2 },
      kind: 'message',
      channel: 'preferred',
      subject: 'How was your visit to {practice_name}?',
      template: `Hi {first_name}, thank you for visiting {practice_name} today. If you have a minute, ${OFFER_EN}`,
      template_es: `Hola {first_name}, gracias por visitar {practice_name} hoy. Si tiene un minuto, ${OFFER_ES}`,
    },
    {
      id: 's2',
      timing: { hours: 72 },
      kind: 'message',
      channel: 'preferred',
      subject: 'A quick reminder from {practice_name}',
      template: `A quick reminder from {practice_name}: if you have a minute, ${OFFER_EN}`,
      template_es: `Un breve recordatorio de {practice_name}: si tiene un minuto, ${OFFER_ES}`,
    },
  ],
  exit_on: ['replied', 'review_left'],
  on_exhausted: null,
  daily_cap: 60,
};

export const REVIEW_REQUESTS_SEED: WorkflowSeed = {
  key: 'review_requests',
  name: 'Review requests',
  description: 'Asks every patient for a public review after a visit: the same text and link for everyone, with a private reply offered.',
  pattern: 'cadence',
  kind: 'review',
  settings,
  on_in_atlantic: false,
  banner: "Doctible already sends review requests for this practice. Turn this on only after Doctible's are switched off, so no patient gets two.",
};
