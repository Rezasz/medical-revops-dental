// Referrals (FD-56, spec §6.5 pattern 3 "Referral", §6.12): a staff member starts a referral from the patient's page, a
// person picks a specialist who takes the patient's plan, attaches chart documents and sends it through the referral
// network, and the app follows it: received, scheduled, completed or declined. A referral never goes out without a
// person, and a new item is raised only when a person must act: not received, not scheduled in time, declined.
//
// One `exception_checks` row is one referral (ref `ref:<12 hex>`), and its `state` is the referral's. An item is the thing
// a person works: the start item until the send resolves it, then a call item or the declined item when one is needed.
// `data` holds ids and codes and the chosen specialist's business listing, never the reason or a patient's detail.

import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { whenLabel } from '../actions/slots.js';
import { recordAudit } from '../audit/index.js';
import type { ConnectorErrorCode, ConnectorResult } from '../connectors/client.js';
import {
  PRACTICE_TIME_ZONE,
  SPECIALTY_LABELS,
  type ActionField,
  type ChecklistLine,
  type ExceptionView,
  type ParamField,
  type ReferralState,
  type ReferralView,
  type ReferralsApi,
} from '../contracts.js';
import { addEvent, addNote, getConversation, updateConversation } from '../conversations/core.js';
import { listTeams } from '../conversations/teams.js';
import { getCrmPatient } from '../crm/read.js';
import { parseJson, type Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { ReferralPlanType, ReferralUrgency, Specialty, type ReferralStatus } from '../integrations/contracts/referral.js';
import type { PatientDocument } from '../integrations/contracts/pms.js';
import { now as clockNow, realNowMs } from '../lib/clock.js';
import { localParts } from '../lib/time.js';
import { addBusinessDays, addBusinessMinutes } from '../practice/hours.js';
import { getPracticeProfile } from '../practice/profile.js';
import type { WorkflowSeed } from '../workflows/types.js';
import { shortDate } from './labels.js';
import { getCheck, getCheckById, opsRef, raiseException, upsertCheck } from './store.js';
import { ConnectorUnavailable, type ActionCtx, type Actor, type CheckRow, type ExceptionActionDef, type ExceptionCheck, type RunCounts } from './types.js';

const KEY = 'referrals';
const ENGINE_ACTOR: Actor = { kind: 'workflow', key: KEY };
/** Referrals asked about in one run; the ones asked about longest ago go first. */
const MAX_PER_RUN = 60;
const MAX_SPECIALISTS = 8;
const FOLLOW_EVERY_MINUTES = 30;
const DEFAULT_TEAM = 'front_office';

export const referralSettings = z.strictObject({
  // An existing team's key: checked where the db is at hand (the engine at a tick, params), as a schema holds no db.
  team_key: z.string().trim().min(1).max(48),
  /** business hours from sending to "not received" */
  received_business_hours: z.number().int().min(1).max(24).default(8),
  /** business days from receipt to "not scheduled"; an urgent referral waits half, rounded up, at least 1 */
  schedule_business_days: z.number().int().min(1).max(15).default(5),
});
export type ReferralSettings = z.infer<typeof referralSettings>;

// Written in full, every defaulted field explicit: the engine's settings union returns the first schema that accepts them.
export const REFERRALS_SEED: WorkflowSeed = {
  key: KEY,
  name: 'Referrals',
  description: 'A referral never goes out without a person. The app follows it and raises an item only when someone has to act.',
  pattern: 'exception',
  kind: null,
  settings: { team_key: DEFAULT_TEAM, received_business_hours: 8, schedule_business_days: 5 },
  on_in_atlantic: true,
  banner: null,
};

/** The business days an urgent referral waits to be scheduled: half the setting, rounded up, and at least one. */
export const scheduleDays = (urgency: 'routine' | 'urgent', days: number): number => (urgency === 'urgent' ? Math.max(1, Math.ceil(days / 2)) : days);

// ───────────── the row's data ─────────────

const Listing = z.object({ id: z.string(), name: z.string(), practice: z.string(), phone: z.string(), distance_mi: z.number(), accepts: z.array(ReferralPlanType) });
type Listing = z.infer<typeof Listing>;
const History = z.object({ referral_id: z.string(), specialist_id: z.string(), practice: z.string(), outcome: z.string() });

// Every field has a fallback: the row is written by this module only, and a field left out reads as nothing.
const dataSchema = z.object({
  specialty: Specialty.catch('endodontics'),
  urgency: ReferralUrgency.catch('routine'),
  /** the patient's plan type when the specialist was chosen: what `when` compares the listing with */
  plan_type: ReferralPlanType.nullable().catch(null),
  specialist: Listing.nullable().catch(null),
  referral_id: z.string().nullable().catch(null),
  document_ids: z.array(z.string()).catch([]),
  /** the message id of the start reason's private note */
  reason_note: z.number().nullable().catch(null),
  sent_at: z.string().nullable().catch(null),
  received_at: z.string().nullable().catch(null),
  appointment_date: z.string().nullable().catch(null),
  history: z.array(History).catch([]),
  /** call items already raised for this send, so one closed by hand is not raised again */
  alerts: z.array(z.string()).catch([]),
  cancel_why: z.string().nullable().catch(null),
  /** the checklist line the open item is waiting on */
  line: z.string().nullable().catch(null),
});
type Data = z.infer<typeof dataSchema>;
const dataOf = (row: CheckRow): Data => dataSchema.parse(row.data);

const STATES: readonly ReferralState[] = ['draft', 'submitting', 'sent', 'received', 'scheduled', 'completed', 'declined', 'cancelled', 'unknown'];
const stateOf = (row: CheckRow): ReferralState => (STATES as readonly string[]).includes(row.state) ? (row.state as ReferralState) : 'draft';
/** How far a referral got on the network; the states before it was sent are 0. */
const RANK: Partial<Record<ReferralState, number>> = { sent: 1, received: 2, scheduled: 3, completed: 4 };
const rankOf = (state: ReferralState): number => RANK[state] ?? 0;
const FOLLOWED = ['sent', 'received', 'scheduled'];

const shortSpecialty = (s: Specialty): string => SPECIALTY_LABELS[s].replace(/ \(.*\)$/, '');
const upper = (plan: string): string => plan.toUpperCase();

/** Writes the state and the fields of `patch` over the row's data; a field left out keeps its value. */
function save(db: Db, row: CheckRow, state: string, patch: Partial<Data>, extra: { reason?: string | null; checkedAt?: string } = {}): CheckRow {
  const cur = getCheck(db, KEY, row.ref) ?? row;
  return upsertCheck(db, {
    check_key: KEY,
    ref: row.ref,
    patient_id: cur.patient_id,
    state,
    ...(extra.reason !== undefined ? { reason: extra.reason } : {}),
    ...(extra.checkedAt !== undefined ? { checked_at: extra.checkedAt } : {}),
    data: { ...cur.data, ...patch },
  });
}

/**
 * Writes an `exception` event on the row's latest item, and closes that item when `close` and it is still open. The
 * runner's own `clearException` would also set the row's state to `cleared`, which a referral's state must not become.
 *
 * Only an event that closed an item is a clearing: the live counts read an `exception` event with an outcome and no
 * `action` as one. A state change that finds the item already closed is progress, so it carries the state as its
 * `action` (the timeline reads the same words) and is left out of "cleared".
 */
function moveOn(db: Db, row: CheckRow, outcome: string, actor: Actor, now: Date, close: boolean): void {
  const id = row.conversation_id;
  if (id === null) return;
  const closes = close && getConversation(db, id)?.status !== 'resolved';
  addEvent(db, id, 'exception', closes ? { check: KEY, outcome } : { check: KEY, action: outcome, outcome }, actor, now.toISOString());
  if (closes) updateConversation(db, id, { status: 'resolved' }, actor);
}

const planOf = (db: Db, patientId: string | null): z.infer<typeof ReferralPlanType> | null => (patientId === null ? null : (getCrmPatient(db, patientId)?.insurance_plan_type ?? null));

/** The workflow's settings as a person last saved them, read here because the store imports the seeds, which import this file. */
function settingsNow(db: Db): ReferralSettings | null {
  const raw = db
    .prepare('SELECT v.settings FROM workflows w JOIN workflow_versions v ON v.workflow_id = w.id AND v.version = w.version WHERE w.key = ?')
    .pluck()
    .get(KEY) as string | undefined;
  const parsed = raw === undefined ? null : referralSettings.safeParse(parseJson<unknown>(raw, null));
  return parsed?.success ? parsed.data : null;
}

// ───────────── the views ─────────────

export function viewOf(row: CheckRow): ReferralView {
  const d = dataOf(row);
  return {
    ref: row.ref,
    conversation_id: row.conversation_id,
    specialty: d.specialty,
    urgency: d.urgency,
    state: stateOf(row),
    specialist: d.specialist ? { id: d.specialist.id, name: d.specialist.name, practice: d.specialist.practice } : null,
    sent_at: d.sent_at,
    appointment_date: d.appointment_date,
    updated_at: row.updated_at,
  };
}

/** A patient's referrals, newest first. */
export function referralsFor(db: Db, patientId: string): ReferralView[] {
  const ids = db.prepare('SELECT id FROM exception_checks WHERE check_key = ? AND patient_id = ? ORDER BY created_at DESC, id DESC').pluck().all(KEY, patientId) as number[];
  return ids.flatMap((id) => {
    const row = getCheckById(db, id);
    return row ? [viewOf(row)] : [];
  });
}

// ───────────── start ─────────────

/** The patient is not in the CRM mirror. */
export class ReferralPatientNotFound extends Error {
  override name = 'ReferralPatientNotFound';
}

const auditActor = (a: Actor): { kind: 'staff' | 'break_glass' | 'system'; id: number | null } =>
  a.kind === 'staff' ? { kind: 'staff', id: a.id } : a.kind === 'break_glass' ? { kind: 'break_glass', id: null } : { kind: 'system', id: null };

/**
 * Opens a referral: the row `draft`, its item for the team (urgent: priority high), the reason as a private note, the audit
 * row and the event, in one transaction. The reason is in none of them but the note.
 */
export function startReferral(deps: AppDeps, r: ReferralsApi['POST /api/referrals']['body'], actor: Actor): ReferralView {
  const { db } = deps;
  const patient = getCrmPatient(db, r.patient_id);
  if (!patient) throw new ReferralPatientNotFound();
  const teamKey = settingsNow(db)?.team_key ?? DEFAULT_TEAM;
  return db
    .transaction(() => {
      const now = clockNow();
      const ref = `ref:${randomBytes(6).toString('hex')}`;
      // A note is written after the item opens, so its id joins the row's data afterwards.
      const row = upsertCheck(db, {
        check_key: KEY,
        ref,
        patient_id: patient.id,
        state: 'draft',
        reason: null,
        data: { specialty: r.specialty, urgency: r.urgency, plan_type: patient.insurance_plan_type, line: 'specialist' } satisfies Partial<Data>,
      });
      const item = raiseException(
        db,
        referralCheck,
        row,
        { title: `Referral · ${shortSpecialty(r.specialty)} · ${r.urgency}`, team_key: teamKey, visitStart: null, ...(r.urgency === 'urgent' ? { priority: 'high' as const } : {}) },
        actor,
        now,
      );
      if (r.reason !== undefined) save(db, row, 'draft', { reason_note: addNote(db, item.id, r.reason, actor).id });
      const detail = { check: KEY, action: 'start', outcome: 'started' };
      addEvent(db, item.id, 'exception', detail, actor, now.toISOString());
      recordAudit(db, { actor: auditActor(actor), action: 'exception.action', target: { kind: 'exception', id: item.id }, detail });
      return viewOf(getCheck(db, KEY, ref) as CheckRow);
    })
    .immediate();
}

// ───────────── the network ─────────────

const refusal = (code: ConnectorErrorCode): ConnectorUnavailable => new ConnectorUnavailable(code);

/** The first listings the network offers for the referral, nearest first (soonest opening when urgent), without those who declined it. */
async function offered(deps: AppDeps, row: CheckRow, signal: AbortSignal): Promise<Listing[]> {
  const client = deps.connectors.forRole('referral_network');
  if (!client) throw refusal('unavailable');
  const d = dataOf(row);
  const plan = planOf(deps.db, row.patient_id);
  const res = await client.call('search_specialists', { specialty: d.specialty, ...(plan !== null ? { plan_type: plan } : {}), urgency: d.urgency }, signal);
  if (!res.ok) throw refusal(res.code);
  const declined = new Set(d.history.map((h) => h.specialist_id));
  return res.value.specialists
    .filter((s) => !declined.has(s.id))
    .slice(0, MAX_SPECIALISTS)
    .map((s) => ({ id: s.id, name: s.name, practice: s.practice, phone: s.phone, distance_mi: s.distance_miles, accepts: s.accepts }));
}

const DOC_KINDS = ['xray', 'referral_letter', 'treatment_plan', 'perio_chart'] as const;
type DocKind = (typeof DOC_KINDS)[number];
const DOC_WORDS: Record<DocKind, readonly [string, string]> = {
  xray: ['x-ray', 'x-rays'],
  referral_letter: ['referral letter', 'referral letters'],
  treatment_plan: ['treatment plan', 'treatment plans'],
  perio_chart: ['perio chart', 'perio charts'],
};
const isDocKind = (k: string): k is DocKind => (DOC_KINDS as readonly string[]).includes(k);

/** The chart's documents a referral may carry, newest first. */
async function chartDocuments(deps: AppDeps, patientId: string, signal: AbortSignal): Promise<(PatientDocument & { kind: DocKind })[]> {
  const pms = deps.connectors.forRole('pms');
  if (!pms) throw refusal('unavailable');
  const res = await pms.call('list_documents', { patient_id: patientId }, signal);
  if (!res.ok) throw refusal(res.code);
  return res.value.documents
    .flatMap((d) => (isDocKind(d.kind) ? [{ ...d, kind: d.kind }] : []))
    .sort((a, b) => b.created_on.localeCompare(a.created_on) || b.id.localeCompare(a.id));
}

const phoneOf = (e164: string): string => {
  const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e164);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : e164;
};

/** The reason written at the start, read back from its private note. */
function startReason(db: Db, row: CheckRow): string | null {
  const id = dataOf(row).reason_note;
  return id === null ? null : ((db.prepare("SELECT body FROM conversation_messages WHERE id = ? AND kind = 'note'").pluck().get(id) as string | undefined) ?? null);
}

// ───────────── following ─────────────

type Status = { status: ReferralStatus; appointment_date: string | null; updated_at: string };
const LINE_OF = { not_received: 'received', not_scheduled: 'scheduled', declined: 'specialist' } as const;

/** Raises the call item (or the declined item) for the row; the kind is remembered so a closed item is not raised again. */
function raise(db: Db, row: CheckRow, kind: keyof typeof LINE_OF, settings: ReferralSettings, actor: Actor, now: Date): CheckRow {
  const d = dataOf(row);
  const practice = d.specialist?.practice ?? 'the specialist';
  const title = { not_received: `Referral not received · call ${practice}`, not_scheduled: `Referral not scheduled yet · call ${practice}`, declined: 'Referral declined · choose another specialist' }[kind];
  const next = save(db, row, row.state, { alerts: [...d.alerts, kind], line: LINE_OF[kind] }, { reason: kind });
  raiseException(db, referralCheck, next, { title, team_key: settings.team_key, visitStart: null, ...(d.urgency === 'urgent' ? { priority: 'high' as const } : {}) }, actor, now);
  return getCheck(db, KEY, row.ref) as CheckRow;
}

/**
 * What the network says now, applied to the row: a new state writes an `exception` event on the latest item (and closes an
 * item left open for the state it has moved on from); `declined` and the two deadlines raise an item, nothing else does.
 */
function applyStatus(deps: AppDeps, row0: CheckRow, st: Status, now: Date, settings: ReferralSettings | null, actor: Actor): { row: CheckRow; raised: boolean } {
  const { db } = deps;
  return db
    .transaction(() => {
      let row = getCheck(db, KEY, row0.ref) ?? row0;
      if (!FOLLOWED.includes(row.state)) return { row, raised: false };
      const d = dataOf(row);
      const checkedAt = now.toISOString();
      let raised = false;
      if (st.status === 'declined') {
        moveOn(db, row, 'declined', actor, now, true);
        row = save(
          db,
          row,
          'declined',
          {
            history: [...d.history, { referral_id: d.referral_id ?? '', specialist_id: d.specialist?.id ?? '', practice: d.specialist?.practice ?? '', outcome: 'declined' }],
            specialist: null,
            referral_id: null,
            sent_at: null,
            received_at: null,
            appointment_date: null,
            alerts: [],
            line: 'specialist',
          },
          { reason: 'declined', checkedAt },
        );
        if (settings) {
          row = raise(db, row, 'declined', settings, actor, now);
          raised = true;
        }
      } else if (rankOf(st.status) > rankOf(stateOf(row))) {
        moveOn(db, row, st.status, actor, now, true);
        row = save(db, row, st.status, { ...(st.status === 'received' ? { received_at: st.updated_at } : {}), ...(st.status === 'scheduled' || st.status === 'completed' ? { appointment_date: st.appointment_date } : {}) }, { checkedAt });
      } else {
        row = save(db, row, row.state, st.status === 'scheduled' ? { appointment_date: st.appointment_date } : {}, { checkedAt });
      }
      const after = dataOf(row);
      if (settings && !raised && row.state === 'sent' && !after.alerts.includes('not_received') && after.sent_at !== null) {
        const deadline = addBusinessMinutes(new Date(after.sent_at), settings.received_business_hours * 60, getPracticeProfile(db));
        if (now.getTime() > deadline.getTime()) {
          row = raise(db, row, 'not_received', settings, actor, now);
          raised = true;
        }
      }
      if (settings && !raised && row.state === 'received' && !after.alerts.includes('not_scheduled') && after.received_at !== null) {
        const deadline = addBusinessDays(new Date(after.received_at), scheduleDays(after.urgency, settings.schedule_business_days), getPracticeProfile(db));
        if (now.getTime() > deadline.getTime()) {
          row = raise(db, row, 'not_scheduled', settings, actor, now);
          raised = true;
        }
      }
      return { row, raised };
    })
    .immediate();
}

/** A send cut off by a crash leaves `submitting` with no lease: nobody knows whether it went, so a person is asked to check. */
function settleCutOffSends(db: Db): void {
  const ids = db.prepare("SELECT id FROM exception_checks WHERE check_key = ? AND state = 'submitting' AND (lease_until IS NULL OR lease_until < ?)").pluck().all(KEY, realNowMs()) as number[];
  for (const id of ids) {
    const row = getCheckById(db, id);
    if (row) save(db, row, 'unknown', { line: 'sent' });
  }
}

async function run(deps: AppDeps, wf: { settings: ReferralSettings }, _job: string, now: Date, budget: { deadlineMs: number }, signal: AbortSignal): Promise<RunCounts> {
  const { db } = deps;
  const counts: RunCounts = { checked: 0, failed: 0, cleared: 0, more: false };
  settleCutOffSends(db);
  const client = deps.connectors.forRole('referral_network');
  if (!client) return counts; // "Referrals aren't connected": nothing is asked
  const ids = db
    .prepare(`SELECT id FROM exception_checks WHERE check_key = ? AND state IN ('sent', 'received', 'scheduled') ORDER BY checked_at IS NOT NULL, checked_at, id LIMIT ?`)
    .pluck()
    .all(KEY, MAX_PER_RUN) as number[];
  for (const id of ids) {
    if (signal.aborted || realNowMs() >= budget.deadlineMs) break;
    const row = getCheckById(db, id);
    const referral = row ? dataOf(row).referral_id : null;
    if (!row || referral === null) continue;
    const res = await client.call('get_referral_status', { referral_id: referral }, signal);
    counts.checked += 1;
    if (!res.ok) {
      // The network has no such referral (it was reset): noted as asked, so it does not keep the front of the line.
      if (res.code === 'not_found') {
        save(db, row, row.state, {}, { checkedAt: now.toISOString() });
        continue;
      }
      throw refusal(res.code);
    }
    const out = applyStatus(deps, row, res.value, now, wf.settings, ENGINE_ACTOR);
    if (out.raised) counts.failed += 1;
    if (out.row.state === 'completed') counts.cleared += 1;
  }
  return counts;
}

// ───────────── the card ─────────────

const LINES = [
  { id: 'specialist', label: 'Specialist chosen', how: 'A person picks a specialist from the referral network for the specialty, nearest first (soonest opening when urgent).' },
  { id: 'plan', label: "Specialist takes the patient's plan", how: "The specialist's listing includes the patient's plan type." },
  { id: 'documents', label: 'Chart documents attached', how: 'At least one x-ray, referral letter, treatment plan or perio chart goes with the referral.' },
  { id: 'reason', label: 'Reason written', how: 'Between 10 and 1,000 characters, written at the start or when sending.' },
  { id: 'sent', label: 'Sent through the referral network', how: 'A person sends it. The app never sends a referral by itself.' },
  { id: 'received', label: 'Received by the specialist', how: 'The network is asked every 30 minutes while the office is open. A referral not received within the set business hours raises a call item.' },
  { id: 'scheduled', label: 'Appointment scheduled', how: 'The specialist books the patient. Not scheduled within the set business days (half, rounded up, when urgent) raises a call item.' },
  { id: 'completed', label: 'Seen by the specialist', how: 'The network reports the visit done. The referral then ends and nothing more is raised.' },
] as const;

type LineId = (typeof LINES)[number]['id'];

const LOST_ANSWER = "We couldn't confirm it went through. Check the portal before you try again.";
const STATE_LABELS: Record<ReferralState, string> = {
  draft: 'Not sent yet',
  submitting: 'Sending',
  sent: 'Sent',
  received: 'Received',
  scheduled: 'Scheduled',
  completed: 'Seen',
  declined: 'Declined',
  cancelled: 'Cancelled',
  unknown: 'Not confirmed',
};

const localDay = (iso: string): string => shortDate(localParts(new Date(iso), PRACTICE_TIME_ZONE).date);

function checklistOf(db: Db, row: CheckRow): ChecklistLine[] {
  const d = dataOf(row);
  const state = stateOf(row);
  const rank = rankOf(state);
  const plan = planOf(db, row.patient_id);
  const line = (id: LineId, s: ChecklistLine['state'], detail: string | null = null): ChecklistLine => ({ id, label: (LINES.find((l) => l.id === id) as (typeof LINES)[number]).label, state: s, detail });
  const reason = startReason(db, row);
  const gone = state === 'cancelled' || state === 'declined';

  const lastDeclined = d.history[d.history.length - 1];
  const specialist = d.specialist
    ? line('specialist', 'ok', `${d.specialist.name} · ${d.specialist.practice} · ${d.specialist.distance_mi} mi`)
    : state === 'declined'
      ? line('specialist', 'failed', lastDeclined ? `${lastDeclined.practice} declined` : 'Declined')
      : state === 'cancelled'
        ? line('specialist', 'na')
        : line('specialist', 'todo');
  const takes = !d.specialist ? line('plan', plan === null ? 'na' : 'todo') : plan === null ? line('plan', 'na') : d.specialist.accepts.includes(plan) ? line('plan', 'ok') : line('plan', 'failed', `Doesn't take ${upper(plan)}`);

  const sent: ChecklistLine =
    state === 'unknown'
      ? line('sent', 'failed', LOST_ANSWER)
      : state === 'submitting'
        ? line('sent', 'pending', 'Sending now')
        : rank >= 1 && d.sent_at !== null
          ? line('sent', 'ok', `Sent ${localDay(d.sent_at)}`)
          : state === 'cancelled'
            ? line('sent', 'na')
            : line('sent', 'todo');
  const received: ChecklistLine =
    rank >= 2 ? line('received', 'ok') : gone ? line('received', 'na') : rank === 1 ? (d.alerts.includes('not_received') ? line('received', 'failed', 'Not received yet') : line('received', 'pending', 'Waiting for the specialist')) : line('received', 'todo');
  const scheduled: ChecklistLine =
    rank >= 3
      ? line('scheduled', 'ok', d.appointment_date ? shortDate(d.appointment_date) : null)
      : gone
        ? line('scheduled', 'na')
        : rank === 2
          ? d.alerts.includes('not_scheduled')
            ? line('scheduled', 'failed', 'Not scheduled yet')
            : line('scheduled', 'pending', 'Waiting for an appointment')
          : line('scheduled', 'todo');
  return [
    specialist,
    takes,
    rank >= 1 ? line('documents', 'ok', `${d.document_ids.length} attached`) : gone ? line('documents', 'na') : line('documents', 'todo', 'Chosen when sending'),
    rank >= 1 ? line('reason', 'ok') : reason !== null && reason.length >= 10 ? line('reason', 'ok', `${reason.length} characters`) : gone ? line('reason', 'na') : line('reason', 'todo', 'Written when sending'),
    sent,
    received,
    scheduled,
    rank >= 4 ? line('completed', 'ok') : gone ? line('completed', 'na') : line('completed', 'todo'),
  ];
}

async function view(deps: AppDeps, row: CheckRow): Promise<Pick<ExceptionView, 'checklist' | 'facts' | 'state_label'>> {
  const d = dataOf(row);
  const state = stateOf(row);
  const plan = planOf(deps.db, row.patient_id);
  const facts: { label: string; value: string }[] = [
    { label: 'Specialty', value: SPECIALTY_LABELS[d.specialty] },
    { label: 'Urgency', value: d.urgency === 'urgent' ? 'Urgent' : 'Routine' },
  ];
  if (plan !== null) facts.push({ label: 'Plan', value: upper(plan) });
  if (d.specialist) {
    facts.push({ label: 'Specialist', value: `${d.specialist.name}, ${d.specialist.practice}` });
    // Staff-facing: the number to call when the item asks for a call. It is in no log line.
    facts.push({ label: 'Phone', value: phoneOf(d.specialist.phone) }, { label: 'Distance', value: `${d.specialist.distance_mi} mi` });
  }
  const lastDeclined = d.history[d.history.length - 1];
  if (!d.specialist && lastDeclined) facts.push({ label: 'Declined by', value: lastDeclined.practice });
  if (d.referral_id) facts.push({ label: 'Referral', value: d.referral_id });
  if (d.sent_at) facts.push({ label: 'Sent', value: whenLabel({ date: localParts(new Date(d.sent_at), PRACTICE_TIME_ZONE).date, start: localParts(new Date(d.sent_at), PRACTICE_TIME_ZONE).time }) });
  if (d.appointment_date) facts.push({ label: 'Appointment', value: shortDate(d.appointment_date) });
  if (row.checked_at) {
    const local = localParts(new Date(row.checked_at), PRACTICE_TIME_ZONE);
    facts.push({ label: 'Last checked', value: whenLabel({ date: local.date, start: local.time }) });
  }
  const label = state === 'scheduled' && d.appointment_date ? `Scheduled · ${shortDate(d.appointment_date)}` : state === 'draft' && d.specialist ? 'Ready to send' : STATE_LABELS[state];
  return { checklist: checklistOf(deps.db, row), facts, state_label: label };
}

// ───────────── the actions ─────────────

const planAccepted = (d: Data): boolean => d.specialist !== null && (d.plan_type === null || d.specialist.accepts.includes(d.plan_type));
const idString = z.string().min(1).max(64);

const CANCEL_WHY = [
  { value: 'patient_declined', label: 'Patient declined' },
  { value: 'treated_here', label: 'Treated here instead' },
  { value: 'duplicate', label: 'Duplicate' },
  { value: 'other', label: 'Other' },
] as const;
const whyValues = CANCEL_WHY.map((w) => w.value) as [string, ...string[]];

const chooseInput = z.strictObject({ specialist_id: idString });

export const referralChooseSpecialist: ExceptionActionDef<typeof chooseInput> = {
  name: 'choose_specialist',
  label: 'Choose specialist',
  checks: [KEY],
  primary: false,
  confirm: null,
  input: chooseInput,
  when: (row) => ['draft', 'declined'].includes(row.state),
  async fields(deps, row, signal): Promise<ActionField[]> {
    let listings: Listing[] = [];
    try {
      listings = await offered(deps, row, signal);
    } catch (err) {
      // The card is still shown without options when the network does not answer: choosing is retried, nothing is lost.
      if (!(err instanceof ConnectorUnavailable)) throw err;
    }
    const current = dataOf(row).specialist?.id;
    return [
      {
        name: 'specialist_id',
        label: 'Specialist',
        type: 'enum',
        options: listings.map((s) => ({ value: s.id, label: `${s.name} · ${s.practice}`, hint: `${s.distance_mi} mi · takes ${s.accepts.map(upper).join(', ')}` })),
        ...(current !== undefined ? { default: current } : {}),
      },
    ];
  },
  async run(ctx, input) {
    const found = (await offered(ctx.deps, ctx.row, ctx.signal)).find((s) => s.id === input.specialist_id);
    // A specialist the network did not offer (another specialty, a plan not taken, one who declined) is not saved.
    // The dry run says so too: a null preview would read as "nothing to preview" and let a person confirm a no-op.
    if (!found) return { outcome: 'not_listed', resolve: false, preview: [{ label: 'Not saved', value: 'The network does not offer this specialist' }] };
    if (!ctx.dryRun) save(ctx.deps.db, ctx.row, ctx.row.state, { specialist: found, plan_type: planOf(ctx.deps.db, ctx.row.patient_id), line: 'sent' });
    return { outcome: 'chosen', resolve: false, preview: [{ label: 'Specialist', value: `${found.name}, ${found.practice}` }, { label: 'Distance', value: `${found.distance_mi} mi` }] };
  },
};

const sendInput = z.strictObject({
  reason: z.string().trim().min(10).max(1000),
  documents: z.array(idString).min(1).max(20),
});

/** "1 x-ray, 1 referral letter": the chosen documents by kind, in the chart's order of kinds. */
const documentsWords = (docs: readonly { kind: DocKind }[]): string =>
  DOC_KINDS.flatMap((k) => {
    const n = docs.filter((d) => d.kind === k).length;
    return n === 0 ? [] : [`${n} ${DOC_WORDS[k][n === 1 ? 0 : 1]}`];
  }).join(', ');

/** The refusals that say the network did not take the referral; anything else may have been sent. */
const NOT_SENT: ReadonlySet<ConnectorErrorCode> = new Set(['not_found', 'invalid_args', 'conflict', 'not_allowed']);

export const referralSend: ExceptionActionDef<typeof sendInput> = {
  name: 'send',
  label: 'Send referral',
  checks: [KEY],
  primary: true,
  confirm: 'Send this referral to the specialist?',
  input: sendInput,
  // A chosen specialist who takes the plan: without one the runner answers 409 state.
  when: (row) => ['draft', 'declined', 'unknown'].includes(row.state) && planAccepted(dataOf(row)),
  async fields(deps, row, signal): Promise<ActionField[]> {
    let docs: (PatientDocument & { kind: DocKind })[] = [];
    try {
      docs = row.patient_id === null ? [] : await chartDocuments(deps, row.patient_id, signal);
    } catch (err) {
      if (!(err instanceof ConnectorUnavailable)) throw err;
    }
    const reason = startReason(deps.db, row);
    const newestXray = docs.find((d) => d.kind === 'xray');
    return [
      { name: 'reason', label: 'Reason for the referral', type: 'text', min: 10, max: 1000, ...(reason !== null ? { default: reason } : {}) },
      {
        name: 'documents',
        label: 'Chart documents',
        type: 'multi',
        options: docs.map((d) => ({ value: d.id, label: `${DOC_WORDS[d.kind][0].replace(/^./, (c) => c.toUpperCase())} · ${d.title}`, hint: shortDate(d.created_on) })),
        ...(newestXray ? { default: [newestXray.id] } : {}),
      },
    ];
  },
  async run(ctx, input) {
    const { deps, row, signal } = ctx;
    const d = dataOf(row);
    const specialist = d.specialist;
    // Each refusal below answers a preview that says why nothing would go, for the same reason as in `choose_specialist`.
    if (!specialist) return { outcome: 'no_specialist', resolve: false, preview: [{ label: 'Not sent', value: 'No specialist is chosen' }] };
    // The patient's plan may have changed since the specialist was chosen: the mirror is read again before anything goes out.
    const plan = planOf(deps.db, row.patient_id);
    if (plan !== null && !specialist.accepts.includes(plan)) return { outcome: 'plan_not_taken', resolve: false, preview: [{ label: 'Not sent', value: "The specialist doesn't take the patient's plan" }] };
    const chart = row.patient_id === null ? [] : await chartDocuments(deps, row.patient_id, signal);
    const chosen = input.documents.map((id) => chart.find((x) => x.id === id));
    if (chosen.some((x) => x === undefined)) return { outcome: 'document_not_found', resolve: false, preview: [{ label: 'Not sent', value: 'A document is no longer on the chart' }] };
    const picked = chosen.flatMap((x) => (x ? [x] : []));
    const preview = [
      { label: 'Specialist', value: `${specialist.name}, ${specialist.practice}` },
      { label: 'Urgency', value: d.urgency === 'urgent' ? 'Urgent' : 'Routine' },
      { label: 'Documents', value: documentsWords(picked) },
      { label: 'Reason', value: `${input.reason.length} characters` },
    ];
    if (ctx.dryRun) return { outcome: 'sent', resolve: false, preview };

    const client = deps.connectors.forRole('referral_network');
    if (!client || row.patient_id === null) throw refusal('unavailable');
    const { db } = deps;
    // From here the network may have the referral: a lost answer is `unknown` and never retried by itself.
    save(db, row, 'submitting', { document_ids: picked.map((x) => x.id) });
    let res: ConnectorResult<{ referral_id: string; status: 'sent' }> | null;
    try {
      res = await client.call('send_referral', { patient_id: row.patient_id, specialist_id: specialist.id, reason: input.reason, urgency: d.urgency, document_ids: picked.map((x) => x.id) }, signal);
    } catch {
      // A thrown error after the call started is a lost answer, whatever it was: it says nothing about what the network did.
      res = null;
    }
    if (res !== null && res.ok) {
      const sentAt = ctx.now.toISOString();
      db.transaction(() => {
        const sent = save(db, row, 'sent', { referral_id: res.value.referral_id, document_ids: picked.map((x) => x.id), sent_at: sentAt, received_at: null, appointment_date: null, alerts: [], line: null }, { reason: null, checkedAt: sentAt });
        // The referral now waits on the specialist: the item is done.
        moveOn(db, sent, 'sent', ctx.actor, ctx.now, true);
      }).immediate();
      return { outcome: 'sent', resolve: false };
    }
    if (res !== null && NOT_SENT.has(res.code)) {
      save(db, row, row.state, {});
      throw refusal(res.code);
    }
    save(db, row, 'unknown', { line: 'sent' });
    return { outcome: 'unknown', resolve: false };
  },
};

const cancelInput = z.strictObject({ why: z.enum(whyValues) });

export const referralCancel: ExceptionActionDef<typeof cancelInput> = {
  name: 'cancel',
  label: 'Cancel referral',
  checks: [KEY],
  primary: false,
  confirm: null,
  input: cancelInput,
  when: (row) => ['draft', 'declined', 'unknown', ...FOLLOWED].includes(row.state),
  async fields() {
    return [{ name: 'why', label: 'Why?', type: 'enum', options: CANCEL_WHY.map((w) => ({ value: w.value, label: w.label })) }];
  },
  async run(ctx, input) {
    const preview = [{ label: 'The item', value: 'Closes as cancelled' }, { label: 'Following', value: 'Stops' }];
    if (ctx.dryRun) return { outcome: 'cancelled', resolve: false, preview };
    const { db } = ctx.deps;
    db.transaction(() => {
      const row = save(db, ctx.row, 'cancelled', { cancel_why: input.why, line: null }, { reason: null });
      moveOn(db, row, 'cancelled', ctx.actor, ctx.now, true);
    }).immediate();
    return { outcome: 'cancelled', resolve: false, preview };
  },
};

const STATUS_WORDS: Record<ReferralStatus, string> = { sent: 'Sent', received: 'Received', scheduled: 'Scheduled', completed: 'Seen', declined: 'Declined' };
const noInput = z.strictObject({});

export const referralRecheck: ExceptionActionDef<typeof noInput> = {
  name: 'recheck',
  label: 'Check again',
  checks: [KEY],
  primary: false,
  confirm: null,
  input: noInput,
  when: (row) => ['sent', 'received'].includes(row.state),
  async run(ctx: ActionCtx) {
    const { deps, row, signal } = ctx;
    const client = deps.connectors.forRole('referral_network');
    const referral = dataOf(row).referral_id;
    if (!client || referral === null) throw refusal('unavailable');
    const res = await client.call('get_referral_status', { referral_id: referral }, signal);
    if (!res.ok) throw refusal(res.code);
    const st = res.value;
    const outcome = st.status === row.state ? `still_${st.status}` : st.status;
    const preview = [{ label: 'Status', value: STATUS_WORDS[st.status] }, ...(st.appointment_date ? [{ label: 'Appointment', value: shortDate(st.appointment_date) }] : [])];
    if (!ctx.dryRun) applyStatus(deps, row, st, ctx.now, settingsNow(deps.db), ctx.actor);
    return { outcome, resolve: false, preview };
  },
};

// ───────────── the check ─────────────

export const referralCheck: ExceptionCheck<ReferralSettings> = {
  key: KEY,
  ops_type: 'exc_referral',
  label: 'Referrals',
  requests: true,
  // The chart's documents come from the practice-management system, the specialists and the referral itself from the network.
  roles: ['pms', 'referral_network'],
  settings: referralSettings,
  params(db): readonly ParamField[] {
    return [
      { name: 'team_key', label: 'Team that works referrals', type: 'enum', options: listTeams(db).map((t) => ({ value: t.key, label: t.name })), default: DEFAULT_TEAM },
      { name: 'received_business_hours', label: 'Call if not received within', type: 'int', min: 1, max: 24, unit: 'hours', default: 8 },
      { name: 'schedule_business_days', label: 'Call if not scheduled within', type: 'int', min: 1, max: 15, unit: 'days', default: 5 },
    ];
  },
  schedule: () => [{ job: 'follow', kind: 'open_hours', every_minutes: FOLLOW_EVERY_MINUTES }],
  lines: LINES,
  run,
  view,
};
