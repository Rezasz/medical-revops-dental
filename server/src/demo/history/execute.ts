import type Database from 'better-sqlite3';
import { identify } from '../../actions/identity.js';
import { receiveAdLead } from '../../ads/leads.js';
import { openWebRequest } from '../../booking/webRequests.js';
import { callbackLabel } from '../../callbacks/slots.js';
import type { ConversationActor, EventDetail, IsoTime } from '../../contracts.js';
import {
  addDraft,
  addEvent,
  addNote,
  getConversation,
  openOperationsItem,
  openPatientConversation,
  recordInbound,
  recordOutbound,
  setDelivery,
  settleDraft,
  updateConversation,
} from '../../conversations/core.js';
import { sweepPromises } from '../../conversations/promises.js';
import type { Db } from '../../db/core.js';
import { displayName, noteBody, type Values } from '../../forms/fields.js';
import { formById } from '../../forms/store.js';
import { atPracticeTime } from '../../lib/clock.js';
import type { LocalDate } from '../../lib/time.js';
import { recordAttribution } from '../../site/store.js';
import { instantAt, hoursOn } from './plan.js';
import type { HistoryAction, HistoryContext, HistoryTable } from './types.js';

// The writer (FD-78): one practice day's actions, run oldest first inside the caller's transaction. Each action runs in
// `atPracticeTime(action.at, …)`, so FD-14's core stamps what it writes with the time the thing happened. A conversation,
// message, event, draft or hand-off goes through the core as FD-29's actions and the live inbox write them (the
// `handoff` and `visit_booked` writes are the same calls in the same order); a call, turn, run, fill, offer or
// callback is a direct insert in its real column shape. A row the run creates is flagged `demo = 1` in the same
// transaction, or hangs by a NOT NULL foreign key on one that is.
//
// The Growth cases (FD-102) follow the same rule: an ad lead is FD-73's own `receiveAdLead`, a form submission the same core
// writes as FD-69's `takeSubmission` (less the site's count, which the website part writes as `site_daily` rows, and the
// IP mark), and a row in a growth table is flagged and has its keys filled from the episode. An intake never makes its
// own thread: the episode's `open` did, so the thread is flagged and linked like any other.
//
// Nothing is sent: no gate call, no channel provider, no `send_log` row, no push. `sweepPromises` runs at every practice
// hour, so a late answer breaches as it would have live.

const SYSTEM: ConversationActor = { kind: 'system' };
const ASSISTANT: ConversationActor = { kind: 'assistant' };

/** A write the history cannot make; the code only, never a row's content. */
export class HistoryWriteError extends Error {
  override name = 'HistoryWriteError';
  constructor(readonly code: 'no_conversation' | 'no_ads' | 'bad_column' | 'bad_value') {
    super(`demo history write: ${code}`);
  }
}

/** What a day wrote, by kind: the run adds each day's to the setting's counts. */
export type DayCounts = Record<
  | 'conversations'
  | 'messages'
  | 'calls'
  | 'workflow_runs'
  | 'waitlist_fills'
  | 'callbacks'
  | 'handoffs'
  | 'bookings'
  | 'breaches'
  // FD-102: each growth table's flagged rows (`social_threads` has no flag: its rows are counted), the site days left alone because
  // the day and page already had a row, and the operations items opened
  | 'site_daily'
  | 'site_daily_kept'
  | 'attributions'
  | 'booking_holds'
  | 'web_requests'
  | 'form_submissions'
  | 'ad_leads'
  | 'content_items'
  | 'social_posts'
  | 'content_automation_runs'
  | 'social_threads'
  | 'operations'
  // FD-84: the answered surveys
  | 'survey_requests',
  number
>;

const emptyCounts = (): DayCounts => ({
  conversations: 0,
  messages: 0,
  calls: 0,
  workflow_runs: 0,
  waitlist_fills: 0,
  callbacks: 0,
  handoffs: 0,
  bookings: 0,
  breaches: 0,
  site_daily: 0,
  site_daily_kept: 0,
  attributions: 0,
  booking_holds: 0,
  web_requests: 0,
  form_submissions: 0,
  ad_leads: 0,
  content_items: 0,
  social_posts: 0,
  content_automation_runs: 0,
  social_threads: 0,
  operations: 0,
  survey_requests: 0,
});

interface Episode {
  conversation: number | null;
  patient: string | null;
  run: number | null;
  fill: number | null;
  call: number | null;
  /** the episode's newest outbound message, which a run's step names */
  lastOut: number | null;
  /** the draft waiting for staff, which the next staff message approves */
  draft: number | null;
  /** FD-102: the episode's newest web request, booking hold, form submission, ad lead and content item, which the rows after them name */
  request: number | null;
  hold: number | null;
  submission: number | null;
  lead: number | null;
  item: number | null;
  /** the operations item an `operations` action opened, which `resolve` with `item: true` closes */
  ops: number | null;
}

const COLUMN = /^[a-z][a-z0-9_]*$/;
type Statement = Database.Statement;
const statements = new WeakMap<Db, Map<string, Statement>>();

function prepared(db: Db, sql: string): Statement {
  let byDb = statements.get(db);
  if (!byDb) statements.set(db, (byDb = new Map()));
  let st = byDb.get(sql);
  if (!st) byDb.set(sql, (st = db.prepare(sql)));
  return st;
}

/** One insert in a table's real columns. The column names come from the planners' literals and are checked. */
function insertRow(db: Db, table: string, values: Record<string, unknown>): number {
  const cols = Object.keys(values).filter((c) => values[c] !== undefined);
  for (const c of cols) if (!COLUMN.test(c)) throw new HistoryWriteError('bad_column');
  const args = cols.map((c) => {
    const v = values[c];
    if (v === null || typeof v === 'string' || typeof v === 'number') return v;
    if (typeof v === 'boolean') return v ? 1 : 0;
    throw new HistoryWriteError('bad_value');
  });
  const info = prepared(db, `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...args);
  return Number(info.lastInsertRowid);
}

/** A switch that has a case for every member of its union ends here: a new member is a compile error until it has one. */
function exhaustive(_unreachable: never): void {}

const maxId = (db: Db, table: string, conversation: number): number =>
  prepared(db, `SELECT COALESCE(MAX(id), 0) FROM ${table} WHERE conversation_id = ?`).pluck().get(conversation) as number;

// ───────────── hand-offs ─────────────

/** The note a hand-off leaves for the team: short and generic, as the summary the assistant or the call's end writes. */
const SUMMARIES: Readonly<Record<string, string>> = {
  voicemail: 'Voicemail left on the practice line.',
  missed_call: 'Missed call: nobody answered.',
  'card:emergency': 'Possible dental emergency: please call the patient right away.',
};
const summaryFor = (via: string): string => SUMMARIES[via] ?? 'The patient needs a person to follow up.';

// ───────────── the day ─────────────

/**
 * Runs the day's actions, in time order, with a sweep at every practice hour. Runs inside the caller's transaction and
 * returns what it wrote. An action or table this writer does not know is a type error (the switches end in a `never` check); a
 * plan the writer cannot make (an intake with no thread, a missing column or value) throws HistoryWriteError, and the caller's
 * transaction rolls back.
 */
export function executeDay(db: Db, ctx: HistoryContext, day: LocalDate, planned: readonly HistoryAction[]): DayCounts {
  const counts = emptyCounts();
  const hours = hoursOn(ctx.profile, day);
  const hourly: HistoryAction[] = [];
  if (hours !== null) {
    for (let h = Math.ceil(hours.open / 60); h * 60 <= hours.close; h++) hourly.push({ at: instantAt(day, h * 60), episode: 'hour', kind: 'sweep' });
  }
  // A stable sort: actions at the same instant keep the order their planners gave, and a sweep comes after them
  const actions = [...planned, ...hourly].sort((a, b) => a.at.getTime() - b.at.getTime());

  const langOf = new Map(ctx.patients.map((p) => [p.id, p.lang]));
  const policyOf = new Map(ctx.scenarios.map((s) => [s.key, s.policy]));
  const teamId = new Map<string, number>();
  const episodes = new Map<string, Episode>();
  const episodeOf = (id: string): Episode => {
    let e = episodes.get(id);
    if (!e) episodes.set(id, (e = { conversation: null, patient: null, run: null, fill: null, call: null, lastOut: null, draft: null, request: null, hold: null, submission: null, lead: null, item: null, ops: null }));
    return e;
  };
  const conversationOf = (e: Episode): number => {
    if (e.conversation === null) throw new HistoryWriteError('no_conversation');
    return e.conversation;
  };

  /** A thread this run just made is flagged, and the patient is linked as the live inbound pipeline links one. */
  const adopt = (e: Episode, conversationId: number, patientId: string | null, created: boolean): void => {
    e.conversation = conversationId;
    if (patientId !== null) e.patient = patientId;
    if (!created) return;
    prepared(db, 'UPDATE conversations SET demo = 1 WHERE id = ?').run(conversationId);
    counts.conversations += 1;
    if (patientId === null) return;
    if (getConversation(db, conversationId)?.patient_id !== patientId) updateConversation(db, conversationId, { patient_id: patientId, identity: 'unverified' }, SYSTEM);
    identify({ db }, conversationId);
  };

  const team = (key: string): number => {
    let id = teamId.get(key);
    if (id === undefined) {
      id = prepared(db, 'SELECT id FROM teams WHERE key = ?').pluck().get(key) as number;
      teamId.set(key, id);
    }
    return id;
  };

  const row = (a: Extract<HistoryAction, { kind: 'row' }>, e: Episode): void => {
    const at: IsoTime = a.at.toISOString();
    const values: Record<string, unknown> = { ...a.values };
    const table: HistoryTable = a.table;
    const withConversation = (): void => {
      if (!('conversation_id' in values)) values.conversation_id = e.conversation;
    };
    switch (table) {
      case 'calls': {
        const id = conversationOf(e);
        e.call = insertRow(db, 'calls', {
          source: 'provider',
          ...values,
          conversation_id: id,
          message_floor: maxId(db, 'conversation_messages', id),
          event_floor: maxId(db, 'conversation_events', id),
          turn_floor: maxId(db, 'assistant_turns', id),
          demo: 1,
          created_at: values.created_at ?? at,
          updated_at: values.updated_at ?? at,
        });
        counts.calls += 1;
        return;
      }
      case 'assistant_turns':
        withConversation();
        insertRow(db, table, { trace: '[]', ...values });
        return;
      case 'workflow_runs':
        withConversation();
        e.run = insertRow(db, table, { ...values, demo: 1, created_at: values.created_at ?? at, updated_at: values.updated_at ?? at });
        counts.workflow_runs += 1;
        return;
      case 'workflow_run_steps':
        withConversation();
        // The run's own send is the thread's newest message so far: the step names it
        if (!('message_id' in values)) values.message_id = e.lastOut;
        insertRow(db, table, { ...values, run_id: e.run });
        return;
      case 'waitlist_fills':
        e.fill = insertRow(db, table, { ...values, demo: 1, created_at: values.created_at ?? at, updated_at: values.updated_at ?? at });
        counts.waitlist_fills += 1;
        return;
      case 'waitlist_offers':
        withConversation();
        insertRow(db, table, { ...values, fill_id: e.fill, created_at: values.created_at ?? at, updated_at: values.updated_at ?? at });
        return;
      case 'callbacks': {
        const id = conversationOf(e);
        const callbackId = (prepared(db, 'SELECT COALESCE(MAX(id), 0) + 1 FROM callbacks').pluck().get() as number) ?? 1;
        const teamKey = values.team_key as string;
        const name = prepared(db, 'SELECT name FROM teams WHERE key = ?').pluck().get(teamKey) as string;
        const staff: ConversationActor = { kind: 'staff', id: values.done_by as number };
        // The team's item, as a booked callback opens it, then closed: nothing is left waiting for a person
        const item = openOperationsItem(
          db,
          {
            ops_type: 'callback',
            ops_ref: `callback:${callbackId}`,
            title: `${name} callback ${callbackLabel(values.at as IsoTime, a.at, ctx.profile, 'en')}`,
            payload: { callback_id: callbackId, patient_id: values.patient_id ?? null, phone: values.phone, at: values.at },
            priority: 'normal',
            team_key: teamKey,
          },
          SYSTEM,
        ).conversation;
        prepared(db, 'UPDATE conversations SET demo = 1 WHERE id = ?').run(item.id);
        updateConversation(db, item.id, { status: 'resolved' }, staff);
        insertRow(db, table, { ...values, id: callbackId, conversation_id: id, item_id: item.id, demo: 1, created_at: values.created_at ?? at, updated_at: values.updated_at ?? at });
        counts.callbacks += 1;
        return;
      }
      // ── FD-102: the growth tables ──
      case 'site_daily': {
        // One row per day and page: a day the site already holds is left alone, whatever wrote it
        const day = values.day;
        const page = values.page_id;
        if (typeof day !== 'string' || typeof page !== 'number') throw new HistoryWriteError('bad_value');
        if (prepared(db, 'SELECT 1 FROM site_daily WHERE day = ? AND page_id = ?').get(day, page) !== undefined) {
          counts.site_daily_kept += 1;
          return;
        }
        insertRow(db, table, { ...values, demo: 1 });
        counts.site_daily += 1;
        return;
      }
      case 'attributions': {
        withConversation();
        // The ref is the episode's own row for the source: a hold, a form submission or an ad lead; a chat has none
        const own = { booking: e.hold, form: e.submission, ad_lead: e.lead }[values.source as string];
        if (!('ref' in values)) {
          if (own === null) throw new HistoryWriteError('bad_value');
          values.ref = own === undefined ? null : String(own);
        }
        insertRow(db, table, { ...values, demo: 1, created_at: values.created_at ?? at });
        counts.attributions += 1;
        return;
      }
      case 'booking_holds':
        withConversation();
        e.hold = insertRow(db, table, { ...values, demo: 1, created_at: values.created_at ?? at });
        counts.booking_holds += 1;
        return;
      case 'web_requests':
        values.conversation_id ??= conversationOf(e);
        e.request = insertRow(db, table, { ...values, demo: 1, created_at: values.created_at ?? at });
        counts.web_requests += 1;
        return;
      case 'form_submissions':
        withConversation();
        if (!('web_request_id' in values)) values.web_request_id = e.request;
        e.submission = insertRow(db, table, { ...values, demo: 1, created_at: values.created_at ?? at });
        counts.form_submissions += 1;
        return;
      case 'ad_leads':
        withConversation();
        if (!('web_request_id' in values)) values.web_request_id = e.request;
        e.lead = insertRow(db, table, { ...values, demo: 1, received_at: values.received_at ?? at });
        counts.ad_leads += 1;
        return;
      case 'content_items':
        e.item = insertRow(db, table, { ...values, demo: 1, created_at: values.created_at ?? at, updated_at: values.updated_at ?? at });
        counts.content_items += 1;
        return;
      case 'social_posts':
        if (!('item_id' in values)) values.item_id = e.item;
        insertRow(db, table, { ...values, demo: 1, updated_at: values.updated_at ?? at });
        counts.social_posts += 1;
        return;
      case 'content_automation_runs':
        if (!('item_id' in values)) values.item_id = e.item;
        insertRow(db, table, { ...values, demo: 1, created_at: values.created_at ?? at });
        counts.content_automation_runs += 1;
        return;
      case 'social_threads':
        // No flag of its own: it hangs by its key on the episode's flagged conversation
        values.conversation_id ??= conversationOf(e);
        insertRow(db, table, values);
        counts.social_threads += 1;
        return;
      case 'survey_requests':
        // An answered survey on the episode's own thread; FD-84's planner names the resolve it asks about, the writer adds the flag
        withConversation();
        insertRow(db, table, { ...values, demo: 1, created_at: values.created_at ?? at });
        counts.survey_requests += 1;
        return;
      default:
        return exhaustive(table);
    }
  };

  for (const a of actions) {
    atPracticeTime(a.at, () => {
      if (a.kind === 'sweep') {
        counts.breaches += sweepPromises(db, a.at);
        return;
      }
      const e = episodeOf(a.episode);
      switch (a.kind) {
        case 'open': {
          const r = openPatientConversation(db, { channel: a.channel, address: a.address, patient_id: a.patient_id }, SYSTEM);
          // A call rings an existing thread open again, as the live call path does
          if (!r.created && r.conversation.status !== 'open' && a.channel === 'voice') updateConversation(db, r.conversation.id, { status: 'open' }, SYSTEM);
          adopt(e, r.conversation.id, a.patient_id, r.created);
          return;
        }
        case 'inbound': {
          const r = recordInbound(db, { channel: a.channel, address: a.address, body: a.text, ...(a.call_turn ? { kind: 'call_turn' as const } : {}) });
          adopt(e, r.conversation.id, a.patient_id, r.created);
          counts.messages += 1;
          return;
        }
        case 'outbound': {
          const id = conversationOf(e);
          // A staff message after a draft is that draft's approval: settled as sent by the approver, then recorded
          if (a.author.kind === 'staff' && e.draft !== null) {
            settleDraft(db, e.draft, 'sent', a.author);
            e.draft = null;
          }
          const m = recordOutbound(db, id, { body: a.text, author: a.author, delivery: 'sent', ...(a.call_turn ? { kind: 'call_turn' as const } : {}) });
          setDelivery(db, m.id, 'delivered');
          e.lastOut = m.id;
          counts.messages += 1;
          return;
        }
        case 'draft':
          e.draft = addDraft(db, conversationOf(e), a.text, ASSISTANT).id;
          return;
        case 'turn': {
          const id = conversationOf(e);
          const lang = (e.patient !== null ? langOf.get(e.patient) : undefined) ?? 'en';
          insertRow(db, 'assistant_turns', {
            conversation_id: id,
            started_at: a.at.toISOString(),
            finished_at: new Date(a.at.getTime() + a.latency_ms).toISOString(),
            outcome: a.outcome,
            scenario_key: a.scenario_key,
            policy: a.scenario_key === null ? null : (policyOf.get(a.scenario_key) ?? null),
            language: lang,
            trace: '[]',
            latency_ms: a.latency_ms,
          });
          return;
        }
        case 'event': {
          const id = conversationOf(e);
          if (a.type === 'handoff') {
            // FD-29's hand_off, call for call: the team and priority, the note, then the event
            const team_key = a.detail.team as string;
            updateConversation(db, id, { team_id: team(team_key), ...(a.priority ? { priority: a.priority } : {}) }, a.actor);
            addNote(db, id, summaryFor(a.detail.via as string), a.actor);
            addEvent(db, id, 'handoff', a.detail, a.actor);
            counts.handoffs += 1;
          } else if (a.type === 'visit_booked') {
            addEvent(db, id, 'visit_booked', a.detail, a.actor);
            counts.bookings += 1;
          } else if (a.type === 'call_started') {
            addEvent(db, id, 'call_started', { call_id: e.call, ...a.detail } as EventDetail, a.actor);
          } else if (a.type === 'call_ended') {
            prepared(db, 'UPDATE calls SET message_ceiling = ? WHERE id = ?').run(maxId(db, 'conversation_messages', id), e.call);
            addEvent(db, id, 'call_ended', { call_id: e.call, ...a.detail } as EventDetail, a.actor);
          } else {
            exhaustive(a.type);
          }
          return;
        }
        case 'resolve': {
          // An item that an `operations` opened is its own conversation: `item: true` closes it, and the thread stays as it is
          const id = a.item ? e.ops : conversationOf(e);
          if (id === null) throw new HistoryWriteError('no_conversation');
          updateConversation(db, id, { status: 'resolved' }, a.actor);
          return;
        }
        case 'row':
          row(a, e);
          return;
        case 'ad_lead': {
          const ads = ctx.growth?.ads;
          if (!ads) throw new HistoryWriteError('no_ads');
          // The thread is the episode's `open`: the lead's own intake would otherwise make one that nothing flags
          const id = conversationOf(e);
          const r = receiveAdLead({ db }, ads.connector_id, a.lead);
          // A lead the platform id of which is already stored is another run's (or another lead's), not ours to flag
          if (r.duplicate) throw new HistoryWriteError('bad_value');
          const lead = prepared(db, 'SELECT conversation_id, web_request_id FROM ad_leads WHERE id = ?').get(r.id) as { conversation_id: number | null; web_request_id: number | null };
          if (lead.conversation_id !== null && lead.conversation_id !== id) throw new HistoryWriteError('bad_value');
          prepared(db, 'UPDATE ad_leads SET demo = 1 WHERE id = ?').run(r.id);
          counts.ad_leads += 1;
          counts.attributions += prepared(db, "UPDATE attributions SET demo = 1 WHERE source = 'ad_lead' AND ref = ?").run(String(r.id)).changes;
          if (lead.web_request_id !== null) counts.web_requests += prepared(db, 'UPDATE web_requests SET demo = 1 WHERE id = ?').run(lead.web_request_id).changes;
          e.lead = r.id;
          e.request = lead.web_request_id;
          return;
        }
        case 'form': {
          const id = conversationOf(e);
          const form = formById(db, a.form_id);
          if (form === null) throw new HistoryWriteError('bad_value');
          const via = prepared(db, 'SELECT channel, address FROM conversations WHERE id = ?').get(id) as { channel: string; address: string };
          // takeSubmission's own writes, in its order: the note, the event, the team, the request, the submission, the attribution
          const [first, last] = a.name === displayName({}) ? [undefined, undefined] : a.name.split(' ');
          const values: Values = { ...(first ? { first_name: first } : {}), ...(last ? { last_name: last.replace(/\.$/, '') } : {}), ...(via.channel === 'sms' ? { phone: via.address } : { email: via.address }) };
          addNote(db, id, noteBody(form.name, form.fields, values), SYSTEM);
          addEvent(db, id, 'lead_received', { source: 'form', form: form.key }, SYSTEM, a.at.toISOString());
          const teamId = prepared(db, 'SELECT id FROM teams WHERE key = ?').pluck().get(form.team_key) as number | undefined;
          updateConversation(db, id, { ...(teamId !== undefined ? { team_id: teamId } : {}), ...(form.reply === 'team' ? { assistant: 'off' as const } : {}) }, SYSTEM);
          const request = openWebRequest(db, 'form', id);
          const submission = insertRow(db, 'form_submissions', {
            form_id: form.id,
            conversation_id: id,
            web_request_id: request,
            display_name: a.name,
            status: a.status,
            page_id: a.page_id,
            demo: 1,
            created_at: a.at.toISOString(),
          });
          prepared(db, 'UPDATE web_requests SET demo = 1 WHERE id = ?').run(request);
          counts.web_requests += 1;
          counts.form_submissions += 1;
          if (a.utm !== null) {
            const attribution = recordAttribution(db, { source: 'form', conversation_id: id, ref: String(submission), page_id: a.page_id, ...a.utm });
            prepared(db, 'UPDATE attributions SET demo = 1 WHERE id = ?').run(attribution);
            counts.attributions += 1;
          }
          e.request = request;
          e.submission = submission;
          return;
        }
        case 'answered': {
          // What the gate does for a sent text (gate.ts): the one open request becomes answered
          if (e.request === null) throw new HistoryWriteError('bad_value');
          prepared(db, "UPDATE web_requests SET state = 'answered', answered_at = ? WHERE id = ? AND state = 'open'").run(a.at.toISOString(), e.request);
          if (a.lead_texted) {
            // ...and what sendSpeedToLead leaves of a lead once its text is sent
            if (e.lead === null) throw new HistoryWriteError('bad_value');
            prepared(db, "UPDATE ad_leads SET state = 'texted', texted_at = ?, attempts = 1 WHERE id = ?").run(a.at.toISOString(), e.lead);
          }
          return;
        }
        case 'note':
          addNote(db, conversationOf(e), a.text, a.actor);
          return;
        case 'triage':
          // One call, as the comment handler makes it: only the fields the plan names change
          updateConversation(db, conversationOf(e), { ...(a.assistant ? { assistant: a.assistant } : {}), ...(a.team_key ? { team_id: team(a.team_key) } : {}), ...(a.priority ? { priority: a.priority } : {}) }, a.actor);
          return;
        case 'operations': {
          // FD-70's follow-up item, as the callbacks case opens its own: the item's thread, flagged, with its note and patient
          const { conversation } = openOperationsItem(
            db,
            { ops_type: a.ops_type, ops_ref: a.ops_ref, title: a.title, payload: a.payload, priority: a.priority, team_key: a.team_key },
            a.actor,
          );
          prepared(db, 'UPDATE conversations SET demo = 1 WHERE id = ?').run(conversation.id);
          addNote(db, conversation.id, a.note, a.actor);
          if (a.patient_id !== null) updateConversation(db, conversation.id, { patient_id: a.patient_id }, a.actor);
          e.ops = conversation.id;
          counts.operations += 1;
          return;
        }
        default:
          return exhaustive(a);
      }
    });
  }
  return counts;
}
