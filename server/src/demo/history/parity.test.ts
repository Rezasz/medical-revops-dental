import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TestDeps } from '../../../test/helpers.js';
import { identify } from '../../actions/identity.js';
import { runAction } from '../../actions/run.js';
import { callStats } from '../../calls/read.js';
import { PRACTICE_TIME_ZONE, type CallOutcome, type DemoHistoryView } from '../../contracts.js';
import { addEvent, getConversation, recordInbound, updateConversation } from '../../conversations/core.js';
import type { Db } from '../../db/core.js';
import { inboxCounts, listInbox } from '../../inbox/queries.js';
import { localParts, zonedInstant } from '../../lib/time.js';
import { getPracticeProfile } from '../../practice/profile.js';
import { needFacts, todayFor } from '../../today/queries.js';
import { workflowSummary } from '../../workflows/live.js';
import { openHistoryRig, plannedHistory, SEED, type HistoryRig, type Planned } from '../../../test/history-rig.js';
import { generateHistory } from './run.js';
import type { HistoryAction } from './types.js';

// Parity (FD-78): the readers that show a practice's day (Today, the inbox, Calls, Workflows) read history as they read
// live rows. Every expected number comes from the plan's own actions, worked out here from the action list and never by
// asking the reader under test; the reference rows for FD-29's writes come from running the real actions.

const DAYS = 28;
const OWNER = { kind: 'owner' } as const;
const SYSTEM = { kind: 'system' } as const;
const ASSISTANT = { kind: 'assistant' } as const;
const LIVE_PHONES = ['+16025550191', '+16025550192', '+16025550193'];

let rig: HistoryRig;
beforeAll(async () => {
  rig = await openHistoryRig();
});
afterAll(async () => {
  await rig.close();
});

// One 28-day run, shared by the reading tests: they only read. It and the Needs run are made in hooks, so that a test is
// not one 28-day run slower than the 7.5 s a new test may take under load.
let shared: { deps: TestDeps; db: Db; plan: Planned };
let sharedCleanup: (() => Promise<void>) | null = null;
beforeAll(async () => {
  const f = rig.fresh();
  sharedCleanup = f.cleanup;
  const view = await generateHistory(f.deps, { seed: SEED, days: DAYS, actor: SYSTEM });
  expect([view.state, view.error_class]).toEqual(['done', null]);
  shared = { deps: f.deps, db: f.deps.db, plan: await plannedHistory(f.deps, DAYS) };
}, 90_000);
const ran = (): typeof shared => shared;
afterAll(async () => {
  await sharedCleanup?.();
});

// The Needs run: three live conversations wait on staff (what Demo 2 shows as "3 items need you"), then history runs
let needs: {
  db: Db;
  view: DemoHistoryView;
  beforeTotal: number;
  before: Awaited<ReturnType<typeof todayFor>>;
  after: Awaited<ReturnType<typeof todayFor>>;
  facts: ReturnType<typeof needFacts>;
  afterFacts: ReturnType<typeof needFacts>;
  cleanup(): Promise<void>;
};
beforeAll(async () => {
  const f = rig.fresh();
  const { db } = f.deps;
  for (const phone of LIVE_PHONES) {
    const id = recordInbound(db, { channel: 'sms', address: phone, body: 'Hello' }).conversation.id;
    addEvent(db, id, 'handoff', { team: 'front_office', via: 'hours_faq' }, ASSISTANT);
    updateConversation(db, id, { team_id: db.prepare("SELECT id FROM teams WHERE key = 'front_office'").pluck().get() as number }, ASSISTANT);
  }
  const now = new Date(zonedInstant('2026-11-10', '10:00', PRACTICE_TIME_ZONE));
  const before = await todayFor(f.deps, OWNER);
  const facts = needFacts(db, now);
  const view = await generateHistory(f.deps, { seed: SEED, days: DAYS, actor: SYSTEM });
  needs = { db, view, beforeTotal: before.needs.total, before, after: await todayFor(f.deps, OWNER), facts, afterFacts: needFacts(db, now), cleanup: f.cleanup };
}, 90_000);
afterAll(async () => {
  await needs?.cleanup();
});

const inRange = (at: Date, from: Date, to: Date): boolean => at >= from && at < to;

describe('demo history, read back', () => {
  it('Today, the inbox list, callStats and workflowSummary read history as they read live rows', async () => {
    const { deps, db, plan } = await ran();
    const { actions, threadOf, ctx } = plan;
    expect(actions.length).toBeGreaterThan(5000);

    // ── Today: the conversations the assistant handled alone since the last closing (Monday 16:30, to now)
    const today = await todayFor(deps, OWNER);
    const from = new Date(today.since);
    const to = new Date(today.now);
    expect(today.since).toBe(zonedInstant('2026-11-09', '16:30', PRACTICE_TIME_ZONE).toISOString());
    const spoke = new Set<string>();
    const assistantSaid = new Set<string>();
    const handedOff = new Set<string>();
    const staffSaid = new Set<string>();
    for (const a of actions) {
      if (!inRange(a.at, from, to)) continue;
      const key = threadOf.get(a.episode) as string;
      if (a.kind === 'inbound') spoke.add(key);
      else if (a.kind === 'outbound' && a.author.kind === 'assistant') assistantSaid.add(key);
      else if (a.kind === 'outbound' && a.author.kind === 'staff') staffSaid.add(key);
      else if (a.kind === 'event' && a.type === 'handoff') handedOff.add(key);
    }
    const alone = [...spoke].filter((k) => assistantSaid.has(k) && !handedOff.has(k) && !staffSaid.has(k));
    expect(spoke.size).toBeGreaterThan(3);
    expect(today.handled).toEqual({ conversations: spoke.size, by_assistant: alone.length });

    // ── The inbox: every thread ends resolved, but those the plan leaves waiting on the patient
    const state = new Map<string, 'open' | 'resolved'>();
    for (const a of actions) {
      const key = threadOf.get(a.episode) as string;
      if (a.kind === 'open') {
        if (!state.has(key) || a.channel === 'voice') state.set(key, 'open');
      } else if (a.kind === 'inbound') state.set(key, 'open');
      else if (a.kind === 'resolve') state.set(key, 'resolved');
    }
    const open = [...state.values()].filter((s) => s === 'open').length;
    const resolved = state.size - open;
    expect(open).toBeGreaterThan(0);
    expect(open).toBeLessThanOrEqual(12);
    expect(inboxCounts(db, null).all).toBe(open);
    let listed = 0;
    for (let cursor: string | undefined; ; ) {
      const page = listInbox(db, null, { status: 'resolved', kind: 'patient', limit: 100, ...(cursor ? { cursor } : {}) });
      listed += page.items.length;
      if (page.next_cursor === null) break;
      cursor = page.next_cursor;
    }
    expect(listed).toBe(resolved);
    expect(resolved).toBeGreaterThan(500);

    // ── Calls: the planned `calls` rows, counted over the whole window
    const rows = actions.filter((a): a is Extract<HistoryAction, { kind: 'row' }> => a.kind === 'row' && a.table === 'calls').map((a) => a.values);
    const outcomes: Record<string, number> = {};
    const hours = Array.from({ length: 24 }, () => 0);
    for (const r of rows) {
      outcomes[r.outcome as string] = (outcomes[r.outcome as string] ?? 0) + 1;
      const h = Number(localParts(new Date(r.started_at as string), PRACTICE_TIME_ZONE).time.slice(0, 2));
      hours[h] = (hours[h] ?? 0) + 1;
    }
    const agent = rows.filter((r) => r.handled_by === 'agent').length;
    const stats = callStats(db, { from: ctx.from, to: ctx.to }, getPracticeProfile(db));
    const n = (o: CallOutcome): number => outcomes[o] ?? 0;
    expect(rows.length).toBeGreaterThan(200);
    expect(stats).toMatchObject({
      calls: rows.length,
      inbound: rows.length,
      outbound: 0,
      agent_answered: agent,
      staff_answered: rows.filter((r) => r.handled_by === 'staff').length,
      agent_pct: Math.round((agent / rows.length) * 100),
      booked: n('booked') + n('new_patient_booked'),
      new_patients: n('new_patient_booked'),
      moved: 0,
      handed_off: n('handed_off'),
      urgent: n('urgent_handoff'),
      missed: n('missed'),
      voicemails: n('voicemail'),
      after_hours: rows.filter((r) => r.after_hours === 1).length,
      by_hour: hours,
    });
    expect(stats.booked).toBeGreaterThan(0);

    // ── Workflows: sends, replies, bookings and the assistant's own, by workflow, over the whole window
    const runs = new Map<string, Record<string, unknown>>();
    const sends = new Map<number, number>();
    for (const a of actions) {
      if (a.kind !== 'row') continue;
      if (a.table === 'workflow_runs') runs.set(a.episode, a.values);
      if (a.table === 'workflow_run_steps' && a.values.outcome === 'sent') {
        const wf = runs.get(a.episode)?.workflow_id as number;
        sends.set(wf, (sends.get(wf) ?? 0) + 1);
      }
    }
    const booking = new Set<string>();
    for (const a of actions) if (a.kind === 'event' && a.type === 'visit_booked' && (a.actor.kind === 'assistant' || a.actor.kind === 'workflow')) booking.add(a.detail.appointment_id as string);
    const since = zonedInstant(ctx.from, '00:00', PRACTICE_TIME_ZONE);
    const summary = workflowSummary(db, since);
    let totalSent = 0;
    for (const row of summary) {
      const wf = ctx.workflows.find((w) => w.key === row.key)!;
      const mine = [...runs.values()].filter((r) => r.workflow_id === wf.id);
      // A goal counts once it is reached: the planner names the run's goal on every run, and fills the reference and time only on a booking
      const booked = mine.filter((r) => r.goal === 'booked' && r.goal_at !== null);
      totalSent += sends.get(wf.id) ?? 0;
      expect({ key: row.key, sent: row.sent, replied: row.replied, booked: row.booked, by_assistant: row.by_assistant }).toEqual({
        key: row.key,
        sent: sends.get(wf.id) ?? 0,
        replied: mine.filter((r) => r.replied_at !== null).length,
        booked: booked.length,
        by_assistant: booked.filter((r) => booking.has(r.goal_ref as string)).length,
      });
    }
    expect(totalSent).toBeGreaterThan(500);
    expect(summary.find((s) => s.kind === 'recall')?.booked).toBeGreaterThan(0);
  });

  it('handoff and visit_booked rows match FD-29\'s', async () => {
    const { db } = await ran();
    // A second database, the real actions: the rows hand_off and book_slot write, for the shapes history wrote
    const ref = rig.fresh();
    try {
      const teamKey = (id: number | null): string | null => (id === null ? null : (db.prepare('SELECT key FROM teams WHERE id = ?').pluck().get(id) as string));
      const norm = (rows: { type: string; actor_kind: string; actor_id: number | null; detail: string }[]): string[] =>
        rows.map((e) => `${e.type}|${e.actor_kind}|${e.actor_id}|${e.detail.replace(/"appointment_id":"[^"]+"/, '"appointment_id":"APPT"').replace(/"message_id":\d+/, '"message_id":"MSG"')}`);
      const eventsOf = (d: Db, id: number, types: string[]): string[] =>
        norm(
          (d.prepare('SELECT type, actor_kind, actor_id, detail FROM conversation_events WHERE conversation_id = ? ORDER BY id').all(id) as { type: string; actor_kind: string; actor_id: number | null; detail: string }[]).filter((e) =>
            types.includes(e.type),
          ),
        );

      // ── hand_off: one thread of each (team, via, actor) history wrote, against the real action on a new thread
      const seen = new Map<string, { conversation_id: number; actor_kind: string; team: string; via: string }>();
      // A thread of one hand-off, so its note and events are the hand-off's alone
      const once = "SELECT conversation_id FROM conversation_events WHERE type = 'handoff' GROUP BY conversation_id HAVING COUNT(*) = 1";
      for (const e of db.prepare(`SELECT conversation_id, actor_kind, detail FROM conversation_events WHERE type = 'handoff' AND conversation_id IN (${once}) ORDER BY id`).all() as { conversation_id: number; actor_kind: string; detail: string }[]) {
        const d = JSON.parse(e.detail) as { team: string; via: string };
        const key = `${d.team}|${d.via}|${e.actor_kind}`;
        if (!seen.has(key)) seen.set(key, { conversation_id: e.conversation_id, actor_kind: e.actor_kind, ...d });
      }
      expect(seen.size).toBeGreaterThanOrEqual(4);
      expect([...seen.values()].map((s) => s.via)).toEqual(expect.arrayContaining(['card:emergency', 'voicemail']));
      let phone = 0;
      for (const s of seen.values()) {
        const mine = getConversation(db, s.conversation_id)!;
        const note = db.prepare("SELECT author_kind, direction, body FROM conversation_messages WHERE conversation_id = ? AND kind = 'note' ORDER BY id").all(s.conversation_id) as { author_kind: string; direction: string; body: string }[];
        expect(note, `${s.team} ${s.via}`).toHaveLength(1);
        const id = recordInbound(ref.deps.db, { channel: 'sms', address: `+1602555018${phone++}`, body: 'Hello' }).conversation.id;
        const actor = s.actor_kind === 'system' ? SYSTEM : ASSISTANT;
        const res = await runAction(ref.deps, id, 'hand_off', { team: s.team, summary: note[0]!.body, priority: mine.priority }, { actor, dryRun: false, via: s.via, signal: new AbortController().signal });
        expect(res.ok).toBe(true);
        const real = getConversation(ref.deps.db, id)!;
        expect({ team: teamKey(real.team_id), priority: real.priority }).toEqual({ team: s.team, priority: mine.priority });
        expect(eventsOf(db, s.conversation_id, ['priority', 'team', 'note', 'handoff'])).toEqual(eventsOf(ref.deps.db, id, ['priority', 'team', 'note', 'handoff']));
        expect(ref.deps.db.prepare("SELECT author_kind, direction, body FROM conversation_messages WHERE conversation_id = ? AND kind = 'note' ORDER BY id").all(id)).toEqual(note);
      }

      // ── visit_booked: a booking by the assistant, and one by a workflow, against the real book_slot
      const booked = db
        .prepare("SELECT conversation_id, actor_kind, detail FROM conversation_events WHERE type = 'visit_booked' AND actor_kind IN ('assistant', 'workflow') ORDER BY id")
        .all() as { conversation_id: number; actor_kind: string; detail: string }[];
      const byKind = (k: string) => booked.find((b) => b.actor_kind === k)!;
      expect([byKind('assistant'), byKind('workflow')].every((b) => b !== undefined)).toBe(true);
      const singles = ref.deps.db
        .prepare(`SELECT id, phone FROM crm_patients WHERE status = 'active' AND phone IN (SELECT phone FROM crm_patients WHERE phone IS NOT NULL GROUP BY phone HAVING COUNT(*) = 1) ORDER BY id`)
        .all() as { id: string; phone: string }[];
      let skip = 0;
      for (const k of ['assistant', 'workflow'] as const) {
        const mineEvent = byKind(k);
        const via = (JSON.parse(mineEvent.detail) as { via: string }).via;
        const thread = recordInbound(ref.deps.db, { channel: 'sms', address: singles[skip++]!.phone, body: 'Hello' }).conversation.id;
        expect(identify(ref.deps, thread).identity).toBe('verified');
        const sig = new AbortController().signal;
        const actor = k === 'assistant' ? ASSISTANT : ({ kind: 'workflow', key: 'recall' } as const);
        const offers = await runAction(ref.deps, thread, 'find_slots', { type: 'prophy' }, { actor, dryRun: false, via, signal: sig });
        expect(offers.ok).toBe(true);
        const slot = (offers as { ok: true; value: { options: { slot_id: string }[] } }).value.options[0]!.slot_id;
        expect((await runAction(ref.deps, thread, 'book_slot', { slot_id: slot }, { actor, dryRun: false, via, signal: sig })).ok).toBe(true);
        const realEvents = eventsOf(ref.deps.db, thread, ['visit_booked']);
        expect(realEvents).toHaveLength(1);
        // The workflow's key rides in the detail as the core writes it; the key itself is the reference's own choice
        const want = eventsOf(db, mineEvent.conversation_id, ['visit_booked']).filter((e) => e.startsWith(`visit_booked|${k}|`) && e.includes(`"via":"${via}"`));
        const wf = (e: string): string => e.replace(/"workflow":"[^"]+"/, '"workflow":"KEY"');
        expect(want.length).toBeGreaterThan(0);
        expect(wf(want[0]!)).toBe(wf(realEvents[0]!));
      }
    } finally {
      await ref.cleanup();
    }
  });

  it('Needs a person is unchanged', () => {
    const n = needs;
    expect(n.beforeTotal).toBe(3);
    expect(n.view.state).toBe('done');
    expect(n.after.needs).toEqual(n.before.needs);
    expect(n.afterFacts).toEqual(n.facts);
    const { db } = n;
    // History leaves nothing for a person: no draft waiting, no callback booked, no operations item open
    expect(db.prepare("SELECT COUNT(*) FROM conversation_messages WHERE kind = 'draft' AND draft_state = 'pending'").pluck().get()).toBe(0);
    expect(db.prepare("SELECT COUNT(*) FROM callbacks WHERE state != 'done'").pluck().get()).toBe(0);
    expect(db.prepare("SELECT COUNT(*) FROM conversations WHERE kind = 'operations' AND status != 'resolved'").pluck().get()).toBe(0);
    expect(db.prepare("SELECT COUNT(*) FROM conversations WHERE kind = 'patient' AND demo = 1 AND status != 'resolved'").pluck().get()).toBeLessThanOrEqual(12);
    expect(db.prepare("SELECT COUNT(*) FROM conversations WHERE kind = 'patient' AND demo = 1 AND status != 'resolved' AND promise_due_at IS NOT NULL").pluck().get()).toBe(0);
  });

  it('breaches come from sweepPromises', async () => {
    const { db, plan } = await ran();
    const { actions, threadOf } = plan;
    // The plan's late answers: an episode with a sweep, then a staff reply after the due time
    const late = new Map<string, { sweep: Date; answered: Date }>();
    for (const a of actions) {
      if (a.kind === 'sweep' && a.episode !== 'hour' && !late.has(a.episode)) late.set(a.episode, { sweep: a.at, answered: new Date(0) });
      if (a.kind === 'outbound' && a.author.kind === 'staff') {
        const l = late.get(a.episode);
        if (l && l.answered.getTime() === 0) l.answered = a.at;
      }
    }
    expect(late.size).toBeGreaterThan(20);
    const breaches = db
      .prepare(
        `SELECT e.at, e.actor_kind, c.channel || ':' || c.address AS thread FROM conversation_events e JOIN conversations c ON c.id = e.conversation_id
         WHERE e.type = 'promise_breached' ORDER BY e.id`,
      )
      .all() as { at: string; actor_kind: string; thread: string }[];
    // Exactly those episodes breached, once each, and only the sweep writes the event, as the system
    expect(breaches).toHaveLength(late.size);
    expect(breaches.every((b) => b.actor_kind === 'system')).toBe(true);
    expect(breaches.map((b) => b.thread).sort()).toEqual([...late.keys()].map((e) => threadOf.get(e) as string).sort());
    // Each is stamped at a sweep the writer ran: the planned one, or the practice hour that came first, and before the answer
    const planned = new Set([...late.values()].map((l) => l.sweep.toISOString()));
    const lastAnswer = Math.max(...[...late.values()].map((l) => l.answered.getTime()));
    for (const b of breaches) {
      const t = new Date(b.at);
      const hourly = t.getUTCMinutes() === 0 && t.getUTCSeconds() === 0;
      expect(planned.has(b.at) || hourly, b.at).toBe(true);
      expect(t.getTime()).toBeLessThanOrEqual(lastAnswer);
    }
  });

  it('a hand-off planned at a priority leaves its conversation at that priority', async () => {
    const { db, plan } = await ran();
    // The last planned hand-off on each thread names the priority its conversation ends at (actions are oldest first)
    const want = new Map<string, string>();
    for (const a of plan.actions) if (a.kind === 'event' && a.type === 'handoff' && a.priority !== undefined) want.set(plan.threadOf.get(a.episode) as string, a.priority);
    expect([...want.values()].filter((p) => p === 'urgent').length).toBeGreaterThan(0);
    for (const [key, priority] of want) {
      const at = key.indexOf(':');
      const got = db.prepare('SELECT priority FROM conversations WHERE channel = ? AND address = ? AND demo = 1').pluck().get(key.slice(0, at), key.slice(at + 1));
      expect(got, key).toBe(priority);
    }
  });
});
