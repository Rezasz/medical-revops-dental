import type Database from 'better-sqlite3';
import { identify } from '../../actions/identity.js';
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
import { atPracticeTime } from '../../lib/clock.js';
import type { LocalDate } from '../../lib/time.js';
import { instantAt, hoursOn } from './plan.js';
import type { HistoryAction, HistoryContext, HistoryTable } from './types.js';

// The writer (FD-78): one practice day's actions, run oldest first inside the caller's transaction. Each action runs in
// `atPracticeTime(action.at, …)`, so FD-14's core stamps what it writes with the time the thing happened. A conversation,
// message, event, draft or hand-off goes through the core as FD-29's actions and the live inbox write them (the
// `handoff` and `visit_booked` writes are the same calls in the same order); a call, turn, run, fill, offer or
// callback is a direct insert in its real column shape. A row the run creates is flagged `demo = 1` in the same
// transaction, or hangs by a NOT NULL foreign key on one that is.
//
// Nothing is sent: no gate call, no channel provider, no `send_log` row, no push. `sweepPromises` runs at every practice
// hour, so a late answer breaches as it would have live.

const SYSTEM: ConversationActor = { kind: 'system' };
const ASSISTANT: ConversationActor = { kind: 'assistant' };

/** A write the history cannot make; the code only, never a row's content. */
export class HistoryWriteError extends Error {
  override name = 'HistoryWriteError';
  constructor(readonly code: 'unsupported_action' | 'no_conversation' | 'bad_column' | 'bad_value') {
    super(`demo history write: ${code}`);
  }
}

/** What a day wrote, by kind: the run adds each day's to the setting's counts. */
export type DayCounts = Record<'conversations' | 'messages' | 'calls' | 'workflow_runs' | 'waitlist_fills' | 'callbacks' | 'handoffs' | 'bookings' | 'breaches', number>;

const emptyCounts = (): DayCounts => ({ conversations: 0, messages: 0, calls: 0, workflow_runs: 0, waitlist_fills: 0, callbacks: 0, handoffs: 0, bookings: 0, breaches: 0 });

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
 * returns what it wrote. A plan with an action this writer does not know throws, and the caller's transaction rolls back.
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
    if (!e) episodes.set(id, (e = { conversation: null, patient: null, run: null, fill: null, call: null, lastOut: null, draft: null }));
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
            throw new HistoryWriteError('unsupported_action');
          }
          return;
        }
        case 'resolve':
          updateConversation(db, conversationOf(e), { status: 'resolved' }, a.actor);
          return;
        case 'row':
          row(a, e);
          return;
      }
    });
  }
  return counts;
}
