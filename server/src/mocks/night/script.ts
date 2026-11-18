import type { Appointment, IncompleteNote, LocalDate, Patient, Provider, TreatmentPlan } from '../../integrations/contracts/pms.js';
import { localParts, zonedInstant } from '../../lib/time.js';

// The patient side of Play the night (spec section 6.2, 11 Demo 2): pure rules over what the mocks hold. A rule picks
// its patient by data (language, plan type, recall state, plan items) in the order the practice texted them, never by
// a name or a fixed id, and fires once a night: `fired` holds the keys already used. Mocks-only; it imports nothing
// from the app.

/** One text the mock SMS provider has seen since the night started. `party` is the patient's number, whichever way it went. */
export interface NightMessage {
  seq: number;
  direction: 'outbound' | 'inbound';
  party: string;
  at: Date;
  status: string;
  /** The app's reference for the send (`send_<id>`), as the provider stored it; null for a text that came in. */
  client_ref: string | null;
}

export type VaState = 'approved' | 'pending' | 'expired';

export interface NightContext {
  /** Practice time, as the mocks' clock reads it. */
  now: Date;
  tz: string;
  /** The number the patients text. */
  practice_phone: string;
  /** The practice date of the night's first step: "the night's first day". */
  first_day: LocalDate;
  patients: readonly Patient[];
  appointments: readonly Appointment[];
  plans: readonly TreatmentPlan[];
  notes: readonly IncompleteNote[];
  providers: readonly Provider[];
  /** Since the night started, oldest first. */
  messages: readonly NightMessage[];
  /** The provider refs of the texts that the app says were Recall's: the recall rules answer these and no others. */
  recall_refs: ReadonlySet<string>;
  /** What the payer mock holds for a VA patient's community-care authorization; null when it holds none. */
  va(patientId: string): VaState | null;
  /** Keys fired so far: `<rule>:<patient>`, `<rule>:<patient>:followup` (then `:followup:2` on), `<rule>:<appointment>`. */
  fired: ReadonlySet<string>;
}

export interface NightReply {
  /** `<rule>:<patient>`, plus `:followup` for the first pick of an offer and `:followup:<n>` for the n-th. */
  key: string;
  from: string;
  to: string;
  body: string;
  /** When it came due. */
  at: Date;
}

export interface NightEffect {
  key: string;
  effect: 'incomplete_note';
  appointment_id: string;
  at: Date;
}

export interface NightRule {
  key: string;
  pick(ctx: NightContext): (NightReply | NightEffect)[];
}

/** The rule a fired key belongs to. */
export const ruleOf = (key: string): string => key.slice(0, key.indexOf(':'));
export const isReply = (x: NightReply | NightEffect): x is NightReply => 'body' in x;

// ───────────── the script's own words ─────────────

const YES = 'Yes please, do you have anything next week?';
const YES_ES = 'Sí, quisiera hacer una cita para la limpieza, por favor.';
const FIRST_WORKS = 'The first one works for me, thanks!';
const FIRST_WORKS_ES = 'La primera está bien, gracias.';
const STOP = 'STOP';
const UNPROMPTED = 'Hi, I think I\'m due for a cleaning. Do you have anything next week?';
// The contract names "the Spanish line" without wording it: this is the same sentence in Spanish.
const UNPROMPTED_ES = 'Hola, creo que me toca una limpieza. ¿Tienen algo disponible la próxima semana?';
const VA_ASK = 'Hi, can I book a cleaning next week?';
const CROWN = 'Is there any way to do a payment plan for the crown?';

const MINUTE_MS = 60_000;
/**
 * A patient answers at most this many of the practice's messages with a pick: the first offer, and each new offer after
 * a pick that did not book (FD-162 books only a time the patient read, so a pick that loses its time is offered again).
 */
const MAX_PICKS = 4;
const UNDELIVERABLE_SUFFIX = '0199'; // the mock carrier's "cannot deliver" numbers (messaging/sms.ts)
const HYGIENE: readonly Appointment['type'][] = ['prophy', 'perio_maint'];
const ACTIVE_VISIT: readonly Appointment['status'][] = ['scheduled', 'confirmed'];

// ───────────── the data the rules read ─────────────

interface Recipient {
  patient: Patient;
  /** Their first text from the practice since the night started. */
  at: Date;
}

interface Index {
  ctx: NightContext;
  today: LocalDate;
  byId: Map<string, Patient>;
  /** A number only one patient holds: the assistant can tell who texts from it. */
  lone: Map<string, Patient>;
  /** Patients the practice texted, in the order it first texted them. */
  recipients: Recipient[];
  /** Patients Recall texted, in the order of that text, with its time: the recall rules' recipients. */
  recallRecipients: Recipient[];
  at(time: string): Date;
}

function indexOf(ctx: NightContext): Index {
  const byId = new Map(ctx.patients.map((p) => [p.id, p]));
  const holders = new Map<string, Patient[]>();
  for (const p of ctx.patients) if (p.phone) holders.set(p.phone, [...(holders.get(p.phone) ?? []), p]);
  const lone = new Map<string, Patient>();
  for (const [phone, ps] of holders) if (ps.length === 1) lone.set(phone, ps[0] as Patient);
  const seen = new Set<string>();
  const seenRecall = new Set<string>();
  const recipients: Recipient[] = [];
  const recallRecipients: Recipient[] = [];
  for (const m of ctx.messages) {
    if (m.direction !== 'outbound' || m.status === 'failed') continue;
    const patient = lone.get(m.party);
    if (!patient) continue;
    if (!seen.has(patient.id)) {
      seen.add(patient.id);
      recipients.push({ patient, at: m.at });
    }
    // A patient another workflow texted first still counts from the text Recall sent them.
    if (m.client_ref !== null && ctx.recall_refs.has(m.client_ref) && !seenRecall.has(patient.id)) {
      seenRecall.add(patient.id);
      recallRecipients.push({ patient, at: m.at });
    }
  }
  return {
    ctx,
    today: localParts(ctx.now, ctx.tz).date,
    byId,
    lone,
    recipients,
    recallRecipients,
    at: (time) => zonedInstant(ctx.first_day, time, ctx.tz),
  };
}

const isVa = (p: Patient): boolean => p.insurance?.plan_type === 'va';
const deliverable = (p: Patient): boolean => p.phone !== null && !p.phone.endsWith(UNDELIVERABLE_SUFFIX);

/** A hygiene visit on the books from today on. */
function hasFutureHygiene(ix: Index, p: Patient): boolean {
  return ix.ctx.appointments.some((a) => a.patient_id === p.id && HYGIENE.includes(a.type) && ACTIVE_VISIT.includes(a.status) && a.date >= ix.today);
}

function hasFutureVisit(ix: Index, p: Patient): boolean {
  return ix.ctx.appointments.some((a) => a.patient_id === p.id && ACTIVE_VISIT.includes(a.status) && a.date >= ix.today);
}

/** Active, due for recall, not on the VA's plan (the VA covers care through its own authorization). */
const recallMember = (p: Patient): boolean => p.status === 'active' && p.recall_due !== null && !isVa(p);

const hasProposedCrown = (ix: Index, p: Patient): boolean =>
  ix.ctx.plans.some(
    (t) => t.patient_id === p.id && t.status === 'open' && t.items.some((i) => i.status === 'proposed' && (/^D27\d\d$/.test(i.cdt_code) || /crown/i.test(i.description))),
  );

// ───────────── slots ─────────────

/** The patient a rule picked and what is due from them. */
interface Slot {
  patient: Patient;
  /** When the first text is due; the epoch for a slot already fired. */
  due: Date;
  first: string;
}

interface Follow {
  /** The pick, sent after the practice's next message to the patient. */
  body: string;
  /** The visit the pick is for is on the books: the patient picks no more. */
  booked(ix: Index, p: Patient): boolean;
}

interface ReplySpec {
  key: string;
  /** null for none. */
  follow: Follow | null;
  choose(ix: Index, used: ReadonlySet<string>): Slot | null;
}

/** The patient a fired key names, for rules whose keys are `<rule>:<patient>`. */
function keptPatient(ix: Index, rule: string): Patient | null {
  for (const key of ix.ctx.fired) {
    const parts = key.split(':');
    if (parts[0] === rule && parts.length === 2) return ix.byId.get(parts[1] as string) ?? null;
  }
  return null;
}

/** The patients Recall texted, in the order of that text, who answer "yes" in `language`; the rule that has none by 18:30 takes a patient who texts unprompted at 18:45. */
function recallReply(key: string, language: 'en' | 'es'): ReplySpec {
  const prompted = language === 'en' ? YES : YES_ES;
  const unprompted = language === 'en' ? UNPROMPTED : UNPROMPTED_ES;
  return {
    key,
    follow: { body: language === 'en' ? FIRST_WORKS : FIRST_WORKS_ES, booked: hasFutureHygiene },
    choose(ix, used) {
      const open = (p: Patient): boolean => !used.has(p.id) && p.preferred_language === language && recallMember(p) && !hasFutureHygiene(ix, p);
      const messaged = ix.recallRecipients.find((r) => open(r.patient));
      if (messaged) return { patient: messaged.patient, due: new Date(messaged.at.getTime() + 20 * MINUTE_MS), first: prompted };
      if (ix.ctx.now.getTime() < ix.at('18:30').getTime()) return null;
      const fallback = ix.ctx.patients.find((p) => open(p) && ix.lone.has(p.phone ?? '') && deliverable(p) && p.contact_prefs.sms);
      return fallback ? { patient: fallback, due: ix.at('18:45'), first: unprompted } : null;
    },
  };
}

const REPLY_SPECS: readonly ReplySpec[] = [
  recallReply('recall_yes_1', 'en'),
  recallReply('recall_yes_2', 'en'),
  recallReply('recall_yes_3', 'en'),
  recallReply('recall_es', 'es'),
  {
    // The fifth Recall recipient on, one no rule above used.
    key: 'stop',
    follow: null,
    choose(ix, used) {
      const r = ix.recallRecipients.filter((x) => recallMember(x.patient)).slice(4).find((x) => !used.has(x.patient.id) && !hasFutureHygiene(ix, x.patient));
      return r ? { patient: r.patient, due: new Date(r.at.getTime() + 30 * MINUTE_MS), first: STOP } : null;
    },
  },
  {
    // A VA patient whose community-care authorization is not in place: the booking raises the VA item at 02:00.
    key: 'va_booking',
    follow: { body: FIRST_WORKS, booked: hasFutureVisit },
    choose(ix, used) {
      const p = ix.ctx.patients.find((x) => {
        if (used.has(x.id) || x.status !== 'active' || !isVa(x) || !deliverable(x) || !x.contact_prefs.sms || !ix.lone.has(x.phone ?? '')) return false;
        const state = ix.ctx.va(x.id);
        return (state === 'pending' || state === 'expired') && !hasFutureVisit(ix, x);
      });
      return p ? { patient: p, due: ix.at('19:30'), first: VA_ASK } : null;
    },
  },
  {
    // The first patient texted (by any workflow) with a proposed crown by 20:00; otherwise one with a number texts unprompted at 20:15.
    key: 'crown_question',
    follow: null,
    choose(ix, used) {
      const ok = (p: Patient): boolean => !used.has(p.id) && p.status === 'active' && p.preferred_language === 'en' && !isVa(p) && deliverable(p) && hasProposedCrown(ix, p);
      const cutoff = ix.at('20:00').getTime();
      const messaged = ix.recipients.find((r) => r.at.getTime() <= cutoff && ok(r.patient));
      if (messaged) return { patient: messaged.patient, due: new Date(messaged.at.getTime() + 25 * MINUTE_MS), first: CROWN };
      if (ix.ctx.now.getTime() < cutoff) return null;
      const candidates = ix.ctx.patients.filter(ok);
      // One the assistant can tell from the number alone, when there is one.
      const p = candidates.find((x) => ix.lone.has(x.phone ?? '') && x.contact_prefs.sms) ?? candidates[0];
      return p ? { patient: p, due: ix.at('20:15'), first: CROWN } : null;
    },
  },
];

/** Every reply rule's slot, in rule order: a rule that has fired keeps its patient, and no patient is in two rules. */
function assign(ix: Index): Map<string, Slot | null> {
  const used = new Set<string>();
  const slots = new Map<string, Slot | null>();
  for (const spec of REPLY_SPECS) {
    const kept = keptPatient(ix, spec.key);
    const slot: Slot | null = kept ? { patient: kept, due: new Date(0), first: '' } : spec.choose(ix, used);
    if (slot) used.add(slot.patient.id);
    slots.set(spec.key, slot);
  }
  return slots;
}

function dueFor(spec: ReplySpec, ctx: NightContext): NightReply[] {
  const ix = indexOf(ctx);
  const slot = assign(ix).get(spec.key);
  if (!slot || !slot.patient.phone) return [];
  const { phone } = slot.patient;
  const key = `${spec.key}:${slot.patient.id}`;
  const reply = (k: string, body: string, at: Date): NightReply => ({ key: k, from: phone, to: ctx.practice_phone, body, at });

  if (!ctx.fired.has(key)) return ctx.now.getTime() >= slot.due.getTime() ? [reply(key, slot.first, slot.due)] : [];
  if (spec.follow === null || spec.follow.booked(ix, slot.patient)) return [];
  let picks = 0;
  while (picks < MAX_PICKS && ctx.fired.has(pickKey(key, picks + 1))) picks += 1;
  if (picks >= MAX_PICKS) return [];
  // A pick waits for the practice's next message to this patient after their latest text, once that text is their
  // last pick (or their first text, before any pick).
  const texts = ctx.messages.filter((m) => m.direction === 'inbound' && m.party === phone);
  const latest = texts.at(-1);
  if (!latest || texts.length <= picks) return [];
  const next = ctx.messages.find((m) => m.direction === 'outbound' && m.party === phone && m.status !== 'failed' && m.seq > latest.seq);
  return next ? [reply(pickKey(key, picks + 1), spec.follow.body, next.at)] : [];
}

/** The key of a patient's n-th pick: the first keeps FD-48's `:followup`. */
const pickKey = (key: string, n: number): string => (n === 1 ? `${key}:followup` : `${key}:followup:${n}`);

/**
 * The dentist's last visit of the night's first day that has no incomplete note: its note is left unsigned. A VA
 * patient's visit is passed over: completing it opens a VA "Send VA treatment record" item (exceptions/va.ts) that
 * the night is not about.
 */
function dayClose(ctx: NightContext): NightEffect[] {
  if ([...ctx.fired].some((k) => ruleOf(k) === 'day_close')) return [];
  const dentists = new Set(ctx.providers.filter((p) => p.kind === 'dentist').map((p) => p.id));
  const noted = new Set(ctx.notes.map((n) => n.appointment_id));
  const onVa = new Set(ctx.patients.filter(isVa).map((p) => p.id));
  const day = ctx.appointments.filter((a) => a.date === ctx.first_day && dentists.has(a.provider_id) && !noted.has(a.id) && !onVa.has(a.patient_id));
  // Today's visits are still scheduled or confirmed in Dentrix when the night starts at closing: the day is over, so they were held.
  const done = day.filter((a) => a.status === 'completed');
  const pool = done.length > 0 ? done : day.filter((a) => ACTIVE_VISIT.includes(a.status));
  const last = [...pool].sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id)).pop();
  return last ? [{ key: `day_close:${last.id}`, effect: 'incomplete_note', appointment_id: last.id, at: ctx.now }] : [];
}

export const NIGHT_RULES: readonly NightRule[] = [
  ...REPLY_SPECS.slice(0, 6).map((spec): NightRule => ({ key: spec.key, pick: (ctx) => dueFor(spec, ctx) })),
  { key: 'day_close', pick: dayClose },
  ...REPLY_SPECS.slice(6).map((spec): NightRule => ({ key: spec.key, pick: (ctx) => dueFor(spec, ctx) })),
];

/** The texts due now that have not fired, in rule order. */
export function dueReplies(ctx: NightContext, fired: ReadonlySet<string>): NightReply[] {
  return NIGHT_RULES.flatMap((r) => r.pick({ ...ctx, fired })).filter(isReply);
}

/** The effects due now that have not fired. */
export function dueEffects(ctx: NightContext, fired: ReadonlySet<string>): NightEffect[] {
  return NIGHT_RULES.flatMap((r) => r.pick({ ...ctx, fired })).filter((x): x is NightEffect => !isReply(x));
}
