import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConversationActor, Notifier, PushMessage, PushRecipient } from '../contracts.js';
import { addEvent, addNote, recordInbound, updateConversation } from '../conversations/core.js';
import { createTeam, setTeamMembers } from '../conversations/teams.js';
import { openDb, type Db } from '../db/index.js';
import type { AppDeps } from '../deps.js';
import { setClockForTests, setDemoOffsetMs } from '../lib/clock.js';
import { captureLogger, makeDeps, seedAgent, type TestDeps, type TmpDb } from '../../test/helpers.js';
import { handoffPushes, handoffTick, startHandoffPush } from './handoffs.js';

// The practice's frozen time. Practice time and real time both read it, so an event written now is fresh.
const T = '2026-11-10T18:00:00.000Z';
const T_MS = Date.parse(T);

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  setClockForTests(null);
});

function rig(log?: TestDeps['log']): { deps: TestDeps; db: Db; tmp: TmpDb } {
  setClockForTests(() => T_MS);
  const made = makeDeps(log ? { log } : {});
  cleanups.push(() => made.tmp.cleanup());
  return { deps: made.deps, db: made.deps.db, tmp: made.tmp };
}

function staff(db: Db, first: string, o: { active?: boolean; role?: 'admin' | 'staff' } = {}) {
  return seedAgent(db, { first_name: first, last_name: 'Testwell', ...o });
}

/** A team, with its members' accounts. */
function team(db: Db, key: string, name: string, members: { id: number }[]) {
  const t = createTeam(db, { key, name });
  setTeamMembers(db, t.id, members.map((m) => ({ staff_id: m.id })));
  return t;
}

/** "Clinical Desk": Pell and Quill active, Idle inactive, and Outsider on no team. */
function clinic(db: Db) {
  const pell = staff(db, 'Pell');
  const quill = staff(db, 'Quill');
  const idle = staff(db, 'Idle', { active: false });
  const outsider = staff(db, 'Outsider');
  const t = team(db, 'clinical', 'Clinical Desk', [pell, quill, idle]);
  return { team: t, pell, quill, idle, outsider };
}

let n = 0;
function inbound(db: Db, text = 'hello') {
  n += 1;
  return recordInbound(db, { channel: 'sms', address: `+1602555${String(1000 + n).slice(-4)}`, body: text, provider_message_id: `ho-${n}` }).conversation;
}

const move = (db: Db, conv: number, teamId: number | null, actor: ConversationActor = { kind: 'system' }) =>
  updateConversation(db, conv, { team_id: teamId }, actor);

const maxEvent = (db: Db): number => db.prepare('SELECT COALESCE(MAX(id), 0) FROM conversation_events').pluck().get() as number;
const eventOf = (db: Db, conv: number, type: string): number =>
  db.prepare('SELECT MAX(id) FROM conversation_events WHERE conversation_id = ? AND type = ?').pluck().get(conv, type) as number;

const CURSOR_KEY = 'push.handoff_cursor';
function setCursor(db: Db, value: number): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(CURSOR_KEY, JSON.stringify(value));
}
function cursorOf(db: Db): unknown {
  const raw = db.prepare('SELECT value FROM settings WHERE key = ?').pluck().get(CURSOR_KEY) as string | undefined;
  return raw === undefined ? undefined : JSON.parse(raw);
}

const tick = (deps: AppDeps, atMs = T_MS) => handoffTick(deps, new Date(atMs));
const bodyOf = (id: number, title: string): PushMessage => ({ title, body: 'Open it in the inbox.', url: `/inbox/${id}`, tag: `conv:${id}` });

describe('handoff pushes', () => {
  it("a team handoff pushes the team's active members, not the actor", async () => {
    const { deps, db } = rig();
    const k = clinic(db);
    const c1 = inbound(db);
    setCursor(db, maxEvent(db));
    move(db, c1.id, k.team.id, { kind: 'staff', id: k.pell.id });
    await tick(deps);
    // Pell moved it (the actor), Idle is inactive, Outsider is on no team: Quill only.
    expect(deps.notifier.sent).toEqual([{ to: { role: 'agent', agent_id: k.quill.id }, msg: bodyOf(c1.id, 'Clinical Desk: a conversation needs you') }]);
    expect(cursorOf(db)).toBe(maxEvent(db));

    // FD-29's hand-off writes a team event and a handoff event in one transaction: each member is pushed once.
    deps.notifier.sent.length = 0;
    const c2 = inbound(db);
    db.transaction(() => {
      move(db, c2.id, k.team.id, { kind: 'assistant' });
      addEvent(db, c2.id, 'handoff', { team: 'clinical', via: 'assistant' }, { kind: 'assistant' });
    })();
    await tick(deps);
    expect(deps.notifier.sent.map((s) => s.to)).toEqual([
      { role: 'agent', agent_id: k.pell.id },
      { role: 'agent', agent_id: k.quill.id },
    ]);
    expect(deps.notifier.sent.every((s) => s.msg.tag === `conv:${c2.id}`)).toBe(true);
  });

  it('a conversation resolved, moved on or moved out of the team by the tick pushes nothing for it', async () => {
    const { deps, db } = rig();
    const k = clinic(db);
    const billing = team(db, 'billing', 'Billing', [staff(db, 'Bram')]);
    const [closed, moved, out] = [inbound(db), inbound(db), inbound(db)];
    setCursor(db, maxEvent(db));
    move(db, closed.id, k.team.id);
    updateConversation(db, closed.id, { status: 'resolved' }, { kind: 'system' });
    move(db, moved.id, k.team.id);
    move(db, moved.id, billing.id);
    move(db, out.id, k.team.id);
    move(db, out.id, null); // a team event whose `to` is null
    await tick(deps);
    // Only the Billing move of `moved` still holds; its team is Billing, not Clinical.
    expect(deps.notifier.sent).toHaveLength(1);
    expect(deps.notifier.sent[0]!.msg).toEqual(bodyOf(moved.id, 'Billing: a conversation needs you'));
  });

  it('urgent also pushes admins', async () => {
    const { deps, db } = rig();
    const k = clinic(db);
    const boss = staff(db, 'Boss', { role: 'admin' });
    setTeamMembers(db, k.team.id, [k.pell, boss].map((m) => ({ staff_id: m.id })));
    const c1 = inbound(db);
    updateConversation(db, c1.id, { priority: 'urgent' }, { kind: 'system' });
    setCursor(db, maxEvent(db));
    // The admin is the actor and a member: skipped as a member, but the admin push still goes out.
    move(db, c1.id, k.team.id, { kind: 'staff', id: boss.id });
    await tick(deps);
    expect(deps.notifier.sent.map((s) => [s.to, s.msg.title])).toEqual([
      [{ role: 'agent', agent_id: k.pell.id }, 'Urgent · Clinical Desk'],
      [{ role: 'admin' }, 'Urgent · Clinical Desk'],
    ]);
    expect(deps.notifier.sent[1]!.msg).toEqual(bodyOf(c1.id, 'Urgent · Clinical Desk'));
  });

  it('no name, number or text in any push', async () => {
    const cap = captureLogger();
    const { deps, db } = rig(cap.log);
    const k = clinic(db);
    const c1 = inbound(db, 'Marisol Quigley here, my molar cracked on 602-555-0143');
    addNote(db, c1.id, 'Marisol Quigley wants a callback about her root canal', { kind: 'staff', id: k.outsider.id });
    updateConversation(db, c1.id, { priority: 'urgent' }, { kind: 'system' });
    const address = db.prepare('SELECT address FROM conversations WHERE id = ?').pluck().get(c1.id) as string;
    setCursor(db, maxEvent(db));
    move(db, c1.id, k.team.id, { kind: 'assistant' });
    await tick(deps);
    expect(deps.notifier.sent).toHaveLength(3);
    // Exactly the fixed message: a title with the team's label, a fixed body, the conversation's path and tag.
    for (const s of deps.notifier.sent) expect(s.msg).toEqual(bodyOf(c1.id, 'Urgent · Clinical Desk'));
    const everything = JSON.stringify(deps.notifier.sent) + cap.text();
    for (const secret of ['Marisol', 'Quigley', 'molar', 'root canal', 'callback', address, address.slice(-7), '0143']) expect(everything).not.toContain(secret);
    // The log names the job and the counts, never the team, a member or the conversation.
    const lines = cap.lines().filter((l) => l.job === 'handoff push');
    expect(lines.map((l) => l.pushes)).toEqual([3]);
    for (const secret of ['clinical', 'Clinical', 'Pell', 'Quill', 'Testwell']) expect(cap.text()).not.toContain(secret);
  });

  it('first start, a stale event, a demo-offset event, a history conversation and a cursor past MAX(id) push nothing', async () => {
    const { deps, db } = rig();
    const k = clinic(db);
    const [first, stale, offset, history, fresh] = [inbound(db), inbound(db), inbound(db), inbound(db), inbound(db)];

    // First start: no cursor yet, and a fresh event already in the table. The cursor is set to MAX(id), nothing sent.
    move(db, first.id, k.team.id);
    expect(cursorOf(db)).toBeUndefined();
    await tick(deps);
    expect(deps.notifier.sent).toEqual([]);
    expect(cursorOf(db)).toBe(maxEvent(db));

    // A stale event: the team moved 11 minutes before the tick.
    setClockForTests(() => T_MS - 11 * 60_000);
    move(db, stale.id, k.team.id);
    setClockForTests(() => T_MS);
    await tick(deps);
    expect(deps.notifier.sent).toEqual([]);
    expect(cursorOf(db)).toBe(maxEvent(db));

    // A demo-offset event: practice time two hours ahead of the real wall clock.
    setDemoOffsetMs(2 * 3600_000);
    move(db, offset.id, k.team.id);
    setDemoOffsetMs(0);
    await tick(deps);
    expect(deps.notifier.sent).toEqual([]);

    // FD-78's history: a flagged conversation, however fresh its event.
    db.prepare('UPDATE conversations SET demo = 1 WHERE id = ?').run(history.id);
    move(db, history.id, k.team.id);
    await tick(deps);
    expect(deps.notifier.sent).toEqual([]);

    // A cursor above MAX(id), as after FD-87's reset, goes back to it, and the next event still pushes.
    setCursor(db, 999_999);
    await tick(deps);
    expect(deps.notifier.sent).toEqual([]);
    expect(cursorOf(db)).toBe(maxEvent(db));
    move(db, fresh.id, k.team.id);
    await tick(deps);
    expect(deps.notifier.sent.map((s) => s.to)).toEqual([
      { role: 'agent', agent_id: k.pell.id },
      { role: 'agent', agent_id: k.quill.id },
    ]);
  });

  it('an event exactly 10 minutes from real time still pushes, and a millisecond more does not', () => {
    const { db } = rig();
    const k = clinic(db);
    const c1 = inbound(db);
    const before = maxEvent(db);
    move(db, c1.id, k.team.id); // written at T
    const count = (atMs: number) => handoffPushes(db, new Date(atMs), before).pushes.length;
    expect([count(T_MS + 600_000), count(T_MS + 600_001)]).toEqual([2, 0]);
    expect([count(T_MS - 600_000), count(T_MS - 600_001)]).toEqual([2, 0]);
  });

  it('twenty a tick, the rest next tick', async () => {
    const { deps, db } = rig();
    const members = ['A', 'B', 'C', 'D', 'E', 'F'].map((x) => staff(db, `Perio${x}`));
    const t = team(db, 'perio', 'Perio', members);
    const convs = [1, 2, 3, 4, 5].map(() => inbound(db));
    setCursor(db, maxEvent(db));
    for (const c of convs) move(db, c.id, t.id);

    // Events are taken whole: three of six is 18, and a fourth would make 24.
    await tick(deps);
    const tags = (from: number) => deps.notifier.sent.slice(from).map((s) => s.msg.tag);
    expect(deps.notifier.sent).toHaveLength(18);
    expect([...new Set(tags(0))]).toEqual(convs.slice(0, 3).map((c) => `conv:${c.id}`));
    expect(cursorOf(db)).toBe(eventOf(db, convs[2]!.id, 'team'));

    await tick(deps);
    expect(deps.notifier.sent).toHaveLength(30);
    expect([...new Set(tags(18))]).toEqual(convs.slice(3).map((c) => `conv:${c.id}`));
    expect(cursorOf(db)).toBe(maxEvent(db));

    await tick(deps);
    expect(deps.notifier.sent).toHaveLength(30);
  });

  it('an event for a team of more than twenty is still taken whole, and its count is logged', async () => {
    const cap = captureLogger();
    const { deps, db } = rig(cap.log);
    const members = Array.from({ length: 25 }, (_, i) => staff(db, `Wide${i}`));
    const t = team(db, 'wide', 'Wide', members);
    const [c1, c2] = [inbound(db), inbound(db)];
    setCursor(db, maxEvent(db));
    move(db, c1.id, t.id);
    move(db, c2.id, t.id);
    await tick(deps);
    expect(deps.notifier.sent).toHaveLength(25);
    expect(cap.lines().filter((l) => l.job === 'handoff push').map((l) => l.pushes)).toEqual([25]);
    expect(cursorOf(db)).toBe(eventOf(db, c1.id, 'team'));
    await tick(deps);
    expect(deps.notifier.sent).toHaveLength(50);
  });

  it('two sweeps at once push each event once', async () => {
    const { deps, db, tmp } = rig();
    // A second connection to the same database file, as a second process would hold.
    const other = openDb(tmp.file);
    cleanups.push(() => other.close());
    const k = clinic(db);
    const convs = [1, 2, 3].map(() => inbound(db));
    setCursor(db, maxEvent(db));
    for (const c of convs) move(db, c.id, k.team.id);

    // A slow provider: the first sweep is still sending when the second one starts.
    const calls: { to: PushRecipient; msg: PushMessage }[] = [];
    const slow: Notifier = {
      async notify(to, msg) {
        await new Promise((r) => setTimeout(r, 5));
        calls.push({ to, msg });
        return 1;
      },
    };
    await Promise.all([tick({ ...deps, notifier: slow }), tick({ ...deps, db: other, notifier: slow })]);
    const sent = calls.map((c) => `${c.msg.tag}:${(c.to as { agent_id: number }).agent_id}`).sort();
    const expected = convs.flatMap((c) => [k.pell.id, k.quill.id].map((id) => `conv:${c.id}:${id}`)).sort();
    expect(sent).toEqual(expected);
  });

  it('the loop sets its cursor at first start, pushes a fresh event, and stop() waits for a tick in flight', async () => {
    const cap = captureLogger();
    const { deps, db } = rig(cap.log);
    const k = clinic(db);
    const [c1, c2, c3] = [inbound(db), inbound(db), inbound(db)];
    move(db, c1.id, k.team.id); // before the first start: never pushed
    const job = startHandoffPush(deps, { intervalMs: 15 });
    cleanups.push(() => void job.stop());
    expect(cursorOf(db)).toBe(maxEvent(db));
    move(db, c2.id, k.team.id);
    await vi.waitFor(() => expect(deps.notifier.sent.map((s) => s.msg.tag)).toEqual([`conv:${c2.id}`, `conv:${c2.id}`]));

    // A tick blocked in the provider: stop() does not resolve until it finishes.
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    let entered = false;
    deps.notifier.notify = async () => {
      entered = true;
      await gate;
      return 1;
    };
    move(db, c3.id, k.team.id);
    await vi.waitFor(() => expect(entered).toBe(true));
    let stopped = false;
    const stopping = job.stop().then(() => (stopped = true));
    await new Promise((r) => setTimeout(r, 60));
    expect(stopped).toBe(false);
    release();
    await stopping;
    expect(stopped).toBe(true);
  });

  it('the loop reads the real clock: an event stamped under a demo offset advances the cursor and pushes nothing', async () => {
    const { deps, db } = rig();
    const k = clinic(db);
    const c = inbound(db);
    setCursor(db, maxEvent(db));
    const job = startHandoffPush(deps, { intervalMs: 15 });
    cleanups.push(() => void job.stop());
    try {
      // Practice time two hours ahead of the real wall clock: the event is stamped by nowIso(), so it reads as 2 h old
      // on the real clock. The loop must call it stale; on the practice clock it would look fresh and push.
      setDemoOffsetMs(2 * 3600_000);
      move(db, c.id, k.team.id);
      await vi.waitFor(() => expect(cursorOf(db)).toBe(maxEvent(db)));
      await new Promise((r) => setTimeout(r, 60)); // a few more ticks, in case the first read missed it
      expect(deps.notifier.sent).toEqual([]);
    } finally {
      setDemoOffsetMs(0);
      await job.stop();
    }
  });
});
