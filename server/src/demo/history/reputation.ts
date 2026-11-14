import { REVIEW_PLATFORM_NAMES } from '../../integrations/contracts/reviews.js';
import { createRandom, deriveSeed, type Random } from '../../lib/random.js';
import type { LocalDate } from '../../lib/time.js';
import { FOLLOW_UP_NOTE } from '../../reputation/suggest.js';
import { callsPart } from './calls.js';
import { episodesPart } from './episodes.js';
import { fillsPart } from './fills.js';
import { replay } from './growth.js';
import { Acts, MINUTE_MS, dayNumber, hoursOn, minuteOfDay, minuteIn, practiceDay, routesOf, textAddress, threadFree, threadKey, staffFor } from './plan.js';
import type { Lang } from './texts.js';
import type { HistoryAction, HistoryContext, HistoryPart, HistoryReview } from './types.js';
import { workflowsPart } from './workflows.js';

// The reputation part (FD-102): one private follow-up on a low review, as a staff member opens it from Reputation. Nothing about
// the review itself is written (ruling 2): the reviews mock's seed already carries the practice's public replies, FD-70's sync
// stores them, and the three drafts awaiting approval are the sync's own. What history adds is the follow-up's own trace: the
// operations item `openFollowUp` opens (without its audit row and its `review_links` row: a link is a staff member's own pick, and
// FD-70's review-request goal reads it), the staff member's text on the patient's own thread, the patient's answer and the close.
//
// The review is the newest one rated 3 stars or lower in the window that meets all of these: `suggestPatients` named a patient for it,
// that patient has a text address and nothing else uses their thread around the review's day (no booking's, no episode of FD-78's four
// parts replayed for that day, ruling 8), and the day has room: the team texts 20 to 90 minutes after the review, in open hours, the
// patient answers 5 to 40 minutes later and the team closes the thread 1 to 5 minutes after that, all before close. None fits: nothing is
// written. No speed-to-lead run is written for it either: the thread is a mirror patient's, which the follow-up audience leaves out (ruling 13).

const FOUR_PARTS: readonly HistoryPart[] = [episodesPart, callsPart, workflowsPart, fillsPart];
const FRONT_OFFICE = 'front_office';

const TEXTS: Record<Lang, { team: string; patient: readonly string[]; close: string }> = {
  en: {
    team: 'Hi, this is the front office at {practice}. We would like to hear how your last visit went. Is there a good time for a call?',
    patient: ['Thanks for asking. A call this week would be fine.', 'Yes, I would like that. Afternoons are best for me.'],
    close: 'Thank you. We will call you soon. Reply here if anything changes.',
  },
  es: {
    team: 'Hola, le escribimos de la recepción de {practice}. Queremos saber cómo le fue en su última visita. ¿Cuándo le conviene una llamada?',
    patient: ['Gracias por preguntar. Una llamada esta semana estaría bien.', 'Sí, me gustaría. Por la tarde me viene mejor.'],
    close: 'Gracias. Le llamaremos pronto. Responda aquí si algo cambia.',
  },
};

export interface FollowUp {
  review: HistoryReview;
  day: LocalDate;
  patient: { id: string; lang: Lang; address: string };
  staff: number;
  /** the team's text, the patient's answer and the team's close, as instants in ms */
  text: number;
  answer: number;
  close: number;
  /** the patient's answer: which of the fixed texts */
  reply: number;
}

const choices = new WeakMap<HistoryContext, FollowUp | null>();

/** The patients whose thread FD-78's four parts use on the day, replayed (the same episode ids and times the run writes). */
function busyOn(ctx: HistoryContext, day: LocalDate): Set<string> {
  const used = new Set<string>();
  for (const part of FOUR_PARTS) for (const a of replay(ctx, day, part)) if ((a.kind === 'open' || a.kind === 'inbound') && a.patient_id !== null) used.add(a.patient_id);
  return used;
}

/** One review's follow-up, or null when the review cannot have one. The times come from the review's own seed, so they do not move with the window. */
function fit(ctx: HistoryContext, review: HistoryReview): FollowUp | null {
  if (review.patient_id === null || review.rating > 3) return null;
  const patient = ctx.patients.find((p) => p.id === review.patient_id);
  const address = patient === undefined ? null : textAddress(patient, 'sms');
  if (patient === undefined || address === null) return null;
  const day = practiceDay(review.posted_at);
  const key = threadKey('sms', address);
  if (ctx.takenAddresses.has(key) || !threadFree(routesOf(ctx).held, key, dayNumber(day))) return null;
  const hours = hoursOn(ctx.profile, day);
  const rng: Random = createRandom(deriveSeed(ctx.seed, 'followup', review.id));
  const staff = staffFor(ctx, FRONT_OFFICE, rng);
  if (hours === null || staff === null || !ctx.teams.some((t) => t.key === FRONT_OFFICE)) return null;
  const posted = Date.parse(review.posted_at);
  const text = posted + minuteIn(rng, 20, 90) * MINUTE_MS + rng.int(0, 59) * 1000;
  const answer = text + minuteIn(rng, 5, 40) * MINUTE_MS + rng.int(0, 59) * 1000;
  const close = answer + minuteIn(rng, 1, 5) * MINUTE_MS + rng.int(0, 59) * 1000;
  const reply = rng.int(0, TEXTS.en.patient.length - 1);
  // Room: the text in open hours, and the close before closing time, on the review's own day
  if (minuteOfDay(new Date(text)) < hours.open || practiceDay(new Date(close)) !== day || minuteOfDay(new Date(close)) + 1 > hours.close) return null;
  // Nothing of FD-78's four parts uses the patient's thread that day
  if (busyOn(ctx, day).has(patient.id)) return null;
  return { review, day, patient: { id: patient.id, lang: patient.lang, address }, staff: staff.staff, text, answer, close, reply };
}

/**
 * The window's one follow-up: the newest low review that fits, worked out once per context. `null` when none does, and the part
 * plans nothing (the writer's `operations` count stays 0 for the run).
 */
export function followUpOf(ctx: HistoryContext): FollowUp | null {
  if (choices.has(ctx)) return choices.get(ctx) ?? null;
  let chosen: FollowUp | null = null;
  // Newest first, as the context holds them
  for (const review of ctx.growth?.low_reviews ?? []) {
    chosen = fit(ctx, review);
    if (chosen !== null) break;
  }
  choices.set(ctx, chosen);
  return chosen;
}

function plan(ctx: HistoryContext, day: LocalDate): HistoryAction[] {
  const f = followUpOf(ctx);
  if (f === null || f.day !== day) return [];
  const { review, patient } = f;
  const actor = { kind: 'staff' as const, id: f.staff };
  const a = new Acts(`rep:${review.id}`);
  const th = { channel: 'sms' as const, address: patient.address, patient_id: patient.id };
  const words = TEXTS[patient.lang];
  const opened = f.text - MINUTE_MS;
  a.add(opened, { kind: 'open', ...th });
  a.add(opened, {
    kind: 'operations',
    ops_type: 'review_followup',
    ops_ref: `review_followup:${review.id}`,
    title: `Private follow-up · ${review.rating}★ ${REVIEW_PLATFORM_NAMES[review.platform]} review`,
    payload: { review_id: review.id },
    priority: 'high',
    team_key: FRONT_OFFICE,
    note: FOLLOW_UP_NOTE,
    patient_id: patient.id,
    actor,
  });
  a.add(f.text, { kind: 'outbound', author: actor, text: words.team.replace('{practice}', ctx.profile.name) });
  a.add(f.answer, { kind: 'inbound', ...th, text: words.patient[f.reply] as string });
  a.add(f.close, { kind: 'outbound', author: actor, text: words.close });
  a.add(f.close, { kind: 'resolve', actor });
  a.add(f.close, { kind: 'resolve', actor, item: true });
  return a.list;
}

export const reputationPart: HistoryPart = { key: 'reputation', plan };
