// What the ⌘K assistant may propose (plan FD-60, spec §6.6), one kind per line in PROPOSAL_KINDS (git's union driver).
// `prepare` is the dry run: it checks everything a real run checks and writes nothing. Code builds what will run: the
// model gives a little input (`input`), and `prepare` returns the stored arguments (`args`) the token binds, with every
// recipient picked by code. `execute` runs only after the maker's OK, through the path the app already guards:
//   text_waitlist   FD-31's startFill per gap, with the entries the card listed; the fill re-checks and sends through the gate
//   message         FD-24's sendReply, so FD-16's gate, with the staff member as author and `prop:<id>` as its key
//   action          FD-29's runAction, with the staff member as actor and approver
//   workflow_on     FD-44's switch-on with the preview token prepare was issued (workflows/status.ts)
//   pause_outreach  FD-16's pause and its gate.outreach_pause audit, in one write
// Nothing here logs: the caller logs the proposal's id, kind, state and code only.

import { z } from 'zod';
import { runAction } from '../../actions/run.js';
import { slotLabel } from '../../actions/slots.js';
import { detectOutbound } from '../../assistant/guardrails/detect.js';
import { getAssistantSettings, humanFirstName } from '../../assistant/settings.js';
import { auditActorOf, recordAudit } from '../../audit/index.js';
import { isAdmin } from '../../auth/roles.js';
import { PRACTICE_TIME_ZONE, type ActionResult, type Channel, type ProposalKind, type ProposalPreview, type SessionUser } from '../../contracts.js';
import { getConversation } from '../../conversations/core.js';
import { getCrmPatient } from '../../crm/read.js';
import type { AppDeps } from '../../deps.js';
import { outreachPaused, setOutreachPaused } from '../../gate/gate.js';
import { InboxError, sendReply } from '../../inbox/actions.js';
import { AppointmentType, LocalDate, LocalTime, type BlockKind } from '../../integrations/contracts/pms.js';
import { now as clockNow } from '../../lib/clock.js';
import { localParts } from '../../lib/time.js';
import { getPracticeProfile } from '../../practice/profile.js';
import { openChairTime } from '../../scheduling/openTime.js';
import { getSchedulingRules } from '../../scheduling/rules.js';
import { candidatesFor, getFillSettings, listOpenFills, providerNameIn, startFill } from '../../waitlist/fill.js';
import { fillText } from '../../waitlist/texts.js';
import { previewCadence } from '../../workflows/preview.js';
import { setWorkflowStatus } from '../../workflows/status.js';
import { getWorkflow } from '../../workflows/store.js';
import { checkCadenceSettings, SettingsError } from '../../workflows/templates.js';
import { WorkflowError } from '../../workflows/types.js';

/** What a proposal may lean on from its ask: the conversation ids this ask's own tools returned. */
export interface ProposeCtx {
  cited: ReadonlySet<string>;
}

export type Prepared<A> = { ok: true; args: A; preview: ProposalPreview } | { ok: false; code: string };
export type Executed = { ok: true; outcome: string } | { ok: false; code: string };

export interface ProposalKindDef<I extends z.ZodObject = z.ZodObject, A extends z.ZodObject = z.ZodObject> {
  kind: ProposalKind;
  /** an admin's (the owner included) */
  adminOnly: boolean;
  /** a staff member's only: the owner gets `not_allowed`, so nothing reaches a patient as the owner (FD-25's consultant) */
  staffMemberOnly: boolean;
  /** what the model gives */
  input: I;
  /** what is stored, signed and run */
  args: A;
  prepare(deps: AppDeps, user: SessionUser, input: z.infer<I>, ctx: ProposeCtx, signal: AbortSignal): Promise<Prepared<z.infer<A>>>;
  execute(deps: AppDeps, user: SessionUser, args: z.infer<A>, proposalId: number, signal: AbortSignal): Promise<Executed>;
}

/** Whether this user may make (and run) a proposal of this kind. */
export function mayPropose(user: SessionUser, def: Pick<ProposalKindDef, 'adminOnly' | 'staffMemberOnly'>): boolean {
  if (def.adminOnly && !isAdmin(user)) return false;
  if (def.staffMemberOnly && user.kind !== 'staff') return false;
  return true;
}

const refused = (code: string): { ok: false; code: string } => ({ ok: false, code });
const ID = z.coerce.number().int().positive();
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;
const staffActor = (user: SessionUser): { kind: 'staff'; id: number } | null => (user.kind === 'staff' ? { kind: 'staff', id: user.staff_id } : null);

/** "Rosa L.": a first name and an initial, the card's way of naming a patient. */
function shortName(deps: AppDeps, patientId: string): string {
  const p = getCrmPatient(deps.db, patientId);
  if (!p) return 'A patient';
  const initial = p.last_name.trim().slice(0, 1);
  return initial ? `${p.first_name} ${initial}.` : p.first_name;
}

/** "Dr. Okafor" stays as it is; "Ana Ruiz" is "Ana". */
const providerShort = (name: string): string => (name.startsWith('Dr.') ? name : (name.split(/\s+/)[0] ?? name));

/** "13:05" as "1:05 PM". */
function clock12(hhmm: string): string {
  const [h = '0', m = '00'] = hhmm.split(':');
  const hour = Number(h);
  return `${hour % 12 === 0 ? 12 : hour % 12}:${m} ${hour < 12 ? 'AM' : 'PM'}`;
}

const toMinutes = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

// ───────────── text_waitlist ─────────────

/** The visit type a gap of this block would be filled with, as the huddle reads it (dailyReports/huddle.ts). */
const TYPE_OF_BLOCK: Record<BlockKind, AppointmentType> = {
  hygiene: 'prophy',
  major_production: 'crown_prep',
  restorative: 'filling',
  emergency_reserve: 'emergency',
  lunch: 'consult',
};
const GAPS_MAX = 3;

const gapArgs = z.strictObject({ start: LocalTime, end: LocalTime, provider_id: z.string().min(1).max(64), type: AppointmentType, entries: z.array(z.string().min(1).max(64)).min(1).max(10) });
const waitlistArgs = z.strictObject({ date: LocalDate, gaps: z.array(gapArgs).min(1).max(GAPS_MAX) });

const textWaitlist: ProposalKindDef<z.ZodObject<{ date: z.ZodOptional<typeof LocalDate> }>, typeof waitlistArgs> = {
  kind: 'text_waitlist',
  adminOnly: false,
  staffMemberOnly: true,
  input: z.strictObject({ date: LocalDate.optional() }),
  args: waitlistArgs,
  async prepare(deps, _user, input, _ctx, signal) {
    const { db, log } = deps;
    const now = clockNow();
    const today = localParts(now, PRACTICE_TIME_ZONE).date;
    if (input.date !== undefined && input.date !== today) return refused('today_only');
    const pms = deps.connectors.forRole('pms');
    if (!pms) return refused('no_pms');
    // Today's open time read as Today reads it (today/queries.ts openTimeOf): FD-35's open time over Dentrix's free time.
    const free = await pms.call('get_availability', { from: today, to: today }, signal);
    if (!free.ok) return refused(free.code);
    const open = openChairTime(free.value.free, today, { rules: getSchedulingRules(db, log), profile: getPracticeProfile(db, log), now });
    const offering = listOpenFills(db, today);
    const gaps = open
      .flatMap((o) => o.intervals.map((g) => ({ provider_id: o.provider_id, start: g.start, end: g.end, type: TYPE_OF_BLOCK[g.block_kind] })))
      // A gap a fill is already offering is not offered again.
      .filter((g) => !offering.some((f) => f.provider_id === g.provider_id && f.start < g.end && f.end > g.start))
      .sort((a, b) => toMinutes(b.end) - toMinutes(b.start) - (toMinutes(a.end) - toMinutes(a.start)) || (a.start < b.start ? -1 : a.start > b.start ? 1 : a.provider_id < b.provider_id ? -1 : 1));
    const perRound = getFillSettings(db).offers_per_round;
    const named = new Set<string>();
    const picked: (z.infer<typeof gapArgs> & { label: string; lang: 'en' | 'es'; names: string[]; provider: string })[] = [];
    for (const g of gaps) {
      if (picked.length >= GAPS_MAX) break;
      // FD-31's own ranking for this time, as the fill will rank it when it runs; code picks, the model never does.
      const got = await candidatesFor(deps, pms, { date: today, start: g.start, end: g.end, provider_id: g.provider_id, type: g.type, patient_id: null }, signal);
      if (!got.ok) return refused(got.code);
      // A patient is offered one time only, as the huddle names a patient once.
      const top = got.found.ranked.filter((c) => !named.has(c.entry.patient_id)).slice(0, perRound);
      const first = top[0];
      if (!first) continue;
      for (const c of top) named.add(c.entry.patient_id);
      const provider = providerNameIn(got.found.names, g.provider_id);
      const lang = got.found.patients.get(first.entry.patient_id)?.lang ?? 'en';
      picked.push({ ...g, entries: top.map((c) => c.entry.id), label: slotLabel(first.slot, provider, lang), lang, names: top.map((c) => shortName(deps, c.entry.patient_id)), provider });
    }
    if (picked.length === 0) return refused('no_match');
    const recipients = picked.reduce((n, g) => n + g.entries.length, 0);
    const lead = picked[0] as (typeof picked)[number];
    return {
      ok: true,
      args: { date: today, gaps: picked.map(({ start, end, provider_id, type, entries }) => ({ start, end, provider_id, type, entries })) },
      preview: {
        eyebrow: 'NEEDS YOUR OK · SMS',
        title: `Text ${plural(recipients, 'waitlist patient')}`,
        rows: picked.map((g) => ({ label: `${clock12(g.start)} · ${providerShort(g.provider)}`, value: g.names.join(', ') })),
        // FD-31's offer, exactly as the first recipient will get it.
        message: fillText('OFFER', lead.lang, { label: lead.label }),
        confirm_label: 'Send texts',
        recipients,
      },
    };
  },
  async execute(deps, user, args) {
    const actor = staffActor(user);
    if (!actor) return refused('not_allowed');
    let sent = 0;
    // A fill still offering holds the rest of its approved entries (outside the texting window, outreach paused, a
    // patient mid-reply) and sends them when the hold lifts, so "0 sent" alone would read as nothing happening.
    let waiting = 0;
    for (const g of args.gaps) {
      const fill = await startFill(deps, { date: args.date, start: g.start, end: g.end, provider_id: g.provider_id, type: g.type, patient_id: null }, { ref: `gap:${args.date}:${g.provider_id}:${g.start}`, entries: g.entries, actor });
      const reached = fill.offers.filter((o) => o.state === 'sent').length;
      sent += reached;
      if (fill.state === 'offering') waiting += Math.max(g.entries.length - fill.offers.length, 0);
    }
    if (waiting === 0) return { ok: true, outcome: `${plural(sent, 'offer')} sent` };
    return { ok: true, outcome: sent === 0 ? `${plural(waiting, 'offer')} waiting to send` : `${plural(sent, 'offer')} sent, ${waiting} waiting to send` };
  },
};

// ───────────── message ─────────────

/** An SMS proposal is at most 480 characters (three segments); other channels take what a staff reply takes (FD-24). */
const MESSAGE_MAX: Partial<Record<Channel, number>> = { sms: 480, whatsapp: 4096, email: 20_000 };
const MESSAGE_MAX_OTHER = 4096;
const length = (s: string): number => Array.from(s).length;
const messageArgs = z.strictObject({ conversation_id: ID, body: z.string().min(1).max(20_000) });

const message: ProposalKindDef<typeof messageArgs, typeof messageArgs> = {
  kind: 'message',
  adminOnly: false,
  staffMemberOnly: true,
  input: messageArgs,
  args: messageArgs,
  async prepare(deps, _user, input, ctx) {
    // Only a conversation this ask's own tools returned: a patient's words cannot point it anywhere else.
    if (!ctx.cited.has(String(input.conversation_id))) return refused('not_cited');
    const c = getConversation(deps.db, input.conversation_id);
    if (!c || c.kind !== 'patient' || c.channel === null) return refused('not_found');
    const max = MESSAGE_MAX[c.channel] ?? MESSAGE_MAX_OTHER;
    if (input.body.trim() === '') return refused('empty');
    if (length(input.body) > max) return refused('too_long');
    // FD-27's check on every patient-facing text: an amount, a diagnosis or "you need" is never proposed.
    if (detectOutbound(input.body, { humanName: humanFirstName(getAssistantSettings(deps.db)) }).length > 0) return refused('unsafe_text');
    const p = c.patient_id ? getCrmPatient(deps.db, c.patient_id) : null;
    const to = p ? `${p.first_name} ${p.last_name}`.trim() : 'An unknown sender';
    return {
      ok: true,
      args: { conversation_id: c.id, body: input.body },
      preview: {
        eyebrow: `NEEDS YOUR OK · ${c.channel.toUpperCase()}`,
        title: `Message ${to}`,
        rows: [
          { label: 'To', value: to },
          { label: 'Channel', value: c.channel === 'sms' ? 'SMS' : c.channel === 'whatsapp' ? 'WhatsApp' : c.channel === 'email' ? 'Email' : c.channel },
        ],
        message: input.body,
        confirm_label: 'Send',
        recipients: 1,
      },
    };
  },
  async execute(deps, user, args, proposalId) {
    const actor = staffActor(user);
    if (!actor) return refused('not_allowed');
    try {
      // FD-24's reply, built as POST /api/inbox/:id/reply builds it: the gate decides, and `prop:<id>` keeps it to one send.
      const { decision } = await sendReply(deps, args.conversation_id, actor, { body: args.body, client_ref: `prop:${proposalId}` });
      if (decision.outcome === 'sent') return { ok: true, outcome: 'Sent' };
      return refused(decision.outcome === 'blocked' ? decision.reason : 'send_failed');
    } catch (err) {
      if (err instanceof InboxError) return refused(err.code);
      throw err;
    }
  },
};

// ───────────── action ─────────────

/** The contract's nine: anything else, a read included, is not a proposal. */
export const PROPOSABLE_ACTIONS = ['confirm_visit', 'reschedule_visit', 'cancel_visit', 'book_slot', 'add_to_waitlist', 'hand_off', 'add_label', 'set_priority', 'add_note'] as const;
const IN_DENTRIX: ReadonlySet<string> = new Set(['confirm_visit', 'reschedule_visit', 'cancel_visit', 'book_slot', 'add_to_waitlist']);
const CONFIRM_LABEL: Record<(typeof PROPOSABLE_ACTIONS)[number], string> = {
  confirm_visit: 'Confirm visit',
  reschedule_visit: 'Move visit',
  cancel_visit: 'Cancel visit',
  book_slot: 'Book',
  add_to_waitlist: 'Add to waitlist',
  hand_off: 'Hand off',
  add_label: 'Add label',
  set_priority: 'Set priority',
  add_note: 'Add note',
};
/** The card's verb as the done line says it: "Cancel the visit" is "Cancelled the visit". */
const DONE_VERB: Record<string, string> = { Confirm: 'Confirmed', Cancel: 'Cancelled', Book: 'Booked', Move: 'Moved', Add: 'Added', Hand: 'Handed', Set: 'Set' };
const actionArgs = z.strictObject({ conversation_id: ID, name: z.string().min(1).max(64), input: z.record(z.string(), z.unknown()) });

/** The card's title, from the dry run's own answer (its label is FD-29's), never from the model's words. */
function actionTitle(deps: AppDeps, name: string, input: Record<string, unknown>, value: unknown): string {
  const v = (value ?? {}) as Record<string, { label?: unknown } | unknown>;
  const label = (k: string): string | null => {
    const inner = v[k] as { label?: unknown } | undefined;
    return inner && typeof inner.label === 'string' ? inner.label : null;
  };
  const team = typeof input.team === 'string' ? ((deps.db.prepare('SELECT name FROM teams WHERE key = ?').pluck().get(input.team) as string | undefined) ?? input.team) : null;
  switch (name) {
    case 'confirm_visit':
      return `Confirm ${label('confirmed') ?? 'the visit'}`;
    case 'cancel_visit':
      return `Cancel ${label('cancelled') ?? 'the visit'}`;
    case 'book_slot':
      return `Book ${label('booked') ?? 'the time'}`;
    case 'reschedule_visit':
      return `Move the visit to ${label('booked') ?? 'the new time'}`;
    case 'add_to_waitlist':
      return 'Add to the waitlist';
    case 'hand_off':
      return `Hand off to ${team ?? 'a team'}`;
    case 'add_label':
      return `Add the label ${typeof input.label === 'string' ? input.label : ''}`.trim();
    case 'set_priority':
      return `Set the priority to ${typeof input.priority === 'string' ? input.priority : ''}`.trim();
    default:
      return 'Add a private note';
  }
}

const action: ProposalKindDef<typeof actionArgs, typeof actionArgs> = {
  kind: 'action',
  adminOnly: false,
  staffMemberOnly: true,
  input: actionArgs,
  args: actionArgs,
  async prepare(deps, user, input, ctx, signal) {
    const actor = staffActor(user);
    if (!actor) return refused('not_allowed');
    if (!(PROPOSABLE_ACTIONS as readonly string[]).includes(input.name)) return refused('not_allowed');
    if (!ctx.cited.has(String(input.conversation_id))) return refused('not_cited');
    const c = getConversation(deps.db, input.conversation_id);
    if (!c || c.kind !== 'patient') return refused('not_found');
    // FD-29's dry run: the tier, channel, ownership and slot checks a real run makes; it must answer ok.
    const dry: ActionResult = await runAction(deps, c.id, input.name, input.input, { actor, dryRun: true, approvedBy: actor.id, via: 'ask', signal });
    if (!dry.ok) return refused(dry.error);
    const p = c.patient_id ? getCrmPatient(deps.db, c.patient_id) : null;
    return {
      ok: true,
      args: { conversation_id: c.id, name: input.name, input: input.input },
      preview: {
        eyebrow: `NEEDS YOUR OK · ${IN_DENTRIX.has(input.name) ? 'DENTRIX' : 'INBOX'}`,
        title: actionTitle(deps, input.name, input.input, dry.value),
        rows: [{ label: 'Patient', value: p ? `${p.first_name} ${p.last_name}`.trim() : 'An unknown sender' }],
        message: null,
        confirm_label: CONFIRM_LABEL[input.name as (typeof PROPOSABLE_ACTIONS)[number]],
        recipients: 0,
      },
    };
  },
  async execute(deps, user, args, _proposalId, signal) {
    const actor = staffActor(user);
    if (!actor) return refused('not_allowed');
    if (!(PROPOSABLE_ACTIONS as readonly string[]).includes(args.name)) return refused('not_allowed');
    // The real run checks the tier, channel, ownership and slot again.
    const done: ActionResult = await runAction(deps, args.conversation_id, args.name, args.input, { actor, dryRun: false, approvedBy: actor.id, via: 'ask', signal });
    if (!done.ok) return refused(done.error);
    const title = actionTitle(deps, args.name, args.input, done.value);
    const verb = title.split(' ', 1)[0] ?? '';
    return { ok: true, outcome: Object.hasOwn(DONE_VERB, verb) ? `${DONE_VERB[verb]}${title.slice(verb.length)}` : title };
  },
};

// ───────────── workflow_on ─────────────

const workflowInput = z.strictObject({ key: z.string().trim().min(1).max(64) });
const workflowArgs = z.strictObject({ key: z.string().min(1).max(64), preview_token: z.string().min(1).max(200) });
const PREVIEW_NAMES = 10;
const EXCLUSION_WORDS: Record<string, string> = { opted_out: 'opted out', no_contact: 'no way to reach', in_run: 'already in it', cooldown: 'contacted recently', excluded: 'excluded' };

const workflowOn: ProposalKindDef<typeof workflowInput, typeof workflowArgs> = {
  kind: 'workflow_on',
  adminOnly: true,
  staffMemberOnly: false,
  input: workflowInput,
  args: workflowArgs,
  async prepare(deps, _user, input) {
    const wf = getWorkflow(deps.db, input.key);
    if (!wf || wf.status === 'archived') return refused('not_found');
    if (wf.pattern !== 'cadence') return refused('unsupported');
    if (wf.status === 'on') return refused('already_on');
    let checked;
    try {
      checked = checkCadenceSettings(deps.db, wf.settings, deps.scheduler.audiences);
    } catch (err) {
      if (err instanceof SettingsError) return refused('invalid_settings');
      throw err;
    }
    // FD-44's preview for the stored settings: the count, the first batch, who is left out, the fields it cannot fill,
    // and the token switching on needs, which the args keep (and the card never shows).
    const preview = previewCadence(deps, wf, checked.settings, checked.audience, clockNow());
    const names = preview.first_batch.slice(0, PREVIEW_NAMES).map((m) => (m.name ?? '').split(/\s+/)[0] || 'A patient');
    const left = Object.entries(preview.excluded)
      .filter(([, n]) => n > 0)
      .map(([why, n]) => `${n} ${EXCLUSION_WORDS[why] ?? why.replace(/_/g, ' ')}`);
    return {
      ok: true,
      args: { key: wf.key, preview_token: preview.token },
      preview: {
        eyebrow: 'NEEDS YOUR OK · OUTREACH',
        title: `Switch on ${wf.name}`,
        rows: [
          { label: 'Who enters', value: plural(preview.count, 'patient') },
          { label: 'First batch', value: `${preview.batch} today, at most ${preview.daily_cap} a day` },
          ...(names.length > 0 ? [{ label: `First ${names.length}`, value: names.join(', ') }] : []),
          ...(left.length > 0 ? [{ label: 'Left out', value: left.join(' · ') }] : []),
          ...(preview.unavailable_fields.length > 0 ? [{ label: "Can't fill yet", value: preview.unavailable_fields.join(', ') }] : []),
        ],
        message: preview.first_batch.find((m) => m.message !== null)?.message ?? null,
        confirm_label: 'Switch on',
        recipients: preview.count,
      },
    };
  },
  async execute(deps, user, args) {
    try {
      const result = setWorkflowStatus(deps, args.key, 'on', args.preview_token, user);
      if ('refused' in result) return refused(result.refused);
      return { ok: true, outcome: `${result.name} is on` };
    } catch (err) {
      if (err instanceof WorkflowError) return refused(err.code);
      throw err;
    }
  },
};

// ───────────── pause_outreach ─────────────

const nothing = z.strictObject({});

const pauseOutreach: ProposalKindDef<typeof nothing, typeof nothing> = {
  kind: 'pause_outreach',
  adminOnly: true,
  staffMemberOnly: false,
  input: nothing,
  args: nothing,
  async prepare(deps) {
    if (outreachPaused(deps.db)) return refused('already_paused');
    return {
      ok: true,
      args: {},
      preview: {
        eyebrow: 'NEEDS YOUR OK · OUTREACH',
        title: 'Pause all outreach',
        rows: [
          { label: 'Stops', value: 'Every proactive text and email, until resumed' },
          { label: 'Still goes', value: 'Replies to patients' },
        ],
        message: null,
        confirm_label: 'Pause outreach',
        recipients: 0,
      },
    };
  },
  async execute(deps, user) {
    // The pause route's two calls, in one immediate write (routes/gate.ts).
    deps.db
      .transaction(() => {
        setOutreachPaused(deps.db, true);
        recordAudit(deps.db, { actor: auditActorOf(user), action: 'gate.outreach_pause' });
      })
      .immediate();
    return { ok: true, outcome: 'Outreach paused' };
  },
};

// Each definition is typed by its own schemas; the list holds them by the common shape the callers use.
const entry = <I extends z.ZodObject, A extends z.ZodObject>(def: ProposalKindDef<I, A>): ProposalKindDef => def as unknown as ProposalKindDef;

// One per line (git's union driver).
export const PROPOSAL_KINDS: readonly ProposalKindDef[] = [
  entry(textWaitlist),
  entry(message),
  entry(action),
  entry(workflowOn),
  entry(pauseOutreach),
];

/** The kind by name, never a property every object has. */
export const kindNamed = (kind: string): ProposalKindDef | undefined => PROPOSAL_KINDS.find((k) => k.kind === kind);
