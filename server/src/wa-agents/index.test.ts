import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Agent, AgentChatObserver, LeadStatus, WaInbound } from '../contracts.js';
import { getLead, listMessages } from '../db/index.js';
import { captureLogger, makeDeps, seedAgent, seedLead, type CapturedLog, type TestDeps, type TmpDb } from '../../test/helpers.js';
import { createAgentObserver } from './index.js';

const PHONE = '+971551234567';
const SECRET_TEXT = 'my villa budget is 4.2M, call me after 6';
let n = 0;

interface Ctx {
  tmp: TmpDb;
  deps: TestDeps;
  cap: CapturedLog;
  observer: AgentChatObserver;
  me: Agent;
  other: Agent;
}

function setup(): Ctx {
  const cap = captureLogger();
  const { deps, tmp } = makeDeps({ log: cap.log });
  const me = seedAgent(tmp.db);
  const other = seedAgent(tmp.db);
  return { tmp, deps, cap, observer: createAgentObserver(deps), me, other };
}

function wa(agentId: number, o: Partial<WaInbound> = {}): WaInbound {
  n += 1;
  return {
    owner: `agent:${agentId}`,
    wa_message_id: `AGWAID${n}`,
    chat_kind: 'user',
    remote_phone: PHONE,
    from_me: false,
    text: SECRET_TEXT,
    media_kind: null,
    timestamp: new Date().toISOString(),
    ...o,
  };
}

const msgCount = (c: Ctx): number => c.tmp.db.prepare('SELECT COUNT(*) FROM messages').pluck().get() as number;
const statusEvents = (c: Ctx, leadId: number): { from_status: string; to_status: string; actor: string; agent_id: number | null }[] =>
  c.tmp.db
    .prepare(`SELECT from_status, to_status, actor, agent_id FROM lead_events WHERE lead_id = ? AND type = 'status'`)
    .all(leadId) as never;

/** No phone digits and no message text anywhere in the log stream. */
function expectNothingPrivateLogged(c: Ctx): void {
  const text = c.cap.text();
  expect(text).not.toContain(PHONE);
  expect(text).not.toContain(PHONE.slice(1));
  expect(text).not.toContain('551234567');
  expect(text).not.toContain('villa');
}

let c: Ctx;
beforeEach(() => {
  c = setup();
});
afterEach(() => {
  vi.restoreAllMocks();
  c.tmp.cleanup();
});

describe('stores chats with the agent’s own assigned leads', () => {
  it.each(['handed_over', 'contacted', 'viewing'] as const)('lead reply on a %s lead → author lead, direction in, agent_id set', async (status) => {
    const lead = seedLead(c.tmp.db, { phone: PHONE, status, agent_id: c.me.id });
    const m = wa(c.me.id);
    await c.observer.onAgentMessage(c.me.id, m);
    const msgs = listMessages(c.tmp.db, lead.id);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({ direction: 'in', author: 'lead', agent_id: c.me.id, text: SECRET_TEXT, wa_message_id: m.wa_message_id, created_at: m.timestamp });
    // A lead replying never changes the status by itself.
    expect(getLead(c.tmp.db, lead.id)!.status).toBe(status);
    expectNothingPrivateLogged(c);
  });

  it('agent’s own message → author agent, direction out, agent_id set', async () => {
    const lead = seedLead(c.tmp.db, { phone: PHONE, status: 'contacted', agent_id: c.me.id });
    await c.observer.onAgentMessage(c.me.id, wa(c.me.id, { from_me: true, text: 'Hi, this is your agent' }));
    expect(listMessages(c.tmp.db, lead.id)).toMatchObject([{ direction: 'out', author: 'agent', agent_id: c.me.id, text: 'Hi, this is your agent' }]);
    expect(statusEvents(c, lead.id)).toEqual([]);
  });

  it('logs at most a debug line with agentId and leadId, never phone or text', async () => {
    const lead = seedLead(c.tmp.db, { phone: PHONE, status: 'handed_over', agent_id: c.me.id });
    await c.observer.onAgentMessage(c.me.id, wa(c.me.id, { from_me: true }));
    await c.observer.onAgentMessage(c.me.id, wa(c.me.id));
    const lines = c.cap.lines();
    expect(lines.length).toBeLessThanOrEqual(2);
    for (const l of lines) {
      expect(l.level).toBe(20);
      const { level: _l, time: _t, pid: _p, hostname: _h, msg: _m, ...fields } = l;
      expect(fields).toEqual({ agentId: c.me.id, leadId: lead.id });
    }
    expectNothingPrivateLogged(c);
  });

  it('never wakes the AI, sends anything or touches Bitrix or the AI pause', async () => {
    const lead = seedLead(c.tmp.db, { phone: PHONE, status: 'handed_over', agent_id: c.me.id, ai_paused_until: null });
    await c.observer.onAgentMessage(c.me.id, wa(c.me.id, { from_me: true }));
    await c.observer.onAgentMessage(c.me.id, wa(c.me.id));
    expect(c.deps.ai.calls).toEqual([]);
    expect(c.deps.waSender.sent).toEqual([]);
    expect(c.deps.bitrix.calls).toEqual([]);
    expect(getLead(c.tmp.db, lead.id)!.ai_paused_until).toBeNull();
  });

  it('never stores a chat on a demo lead', async () => {
    seedLead(c.tmp.db, { phone: PHONE, status: 'handed_over', agent_id: c.me.id, demo: true });
    await c.observer.onAgentMessage(c.me.id, wa(c.me.id));
    expect(msgCount(c)).toBe(0);
  });

  it('same phone: an older closed lead and a newer assigned lead → stored on the assigned one', async () => {
    const old = seedLead(c.tmp.db, { phone: PHONE, status: 'lost', agent_id: c.me.id, created_at: '2026-01-01T00:00:00.000Z' });
    const cur = seedLead(c.tmp.db, { phone: PHONE, status: 'contacted', agent_id: c.me.id, created_at: '2026-06-01T00:00:00.000Z' });
    await c.observer.onAgentMessage(c.me.id, wa(c.me.id));
    expect(listMessages(c.tmp.db, old.id)).toHaveLength(0);
    expect(listMessages(c.tmp.db, cur.id)).toHaveLength(1);
  });

  it('same phone: a newer lead that is not assigned to this agent does not hide the assigned one', async () => {
    const cur = seedLead(c.tmp.db, { phone: PHONE, status: 'viewing', agent_id: c.me.id, created_at: '2026-01-01T00:00:00.000Z' });
    const fresh = seedLead(c.tmp.db, { phone: PHONE, status: 'new', created_at: '2026-06-01T00:00:00.000Z' });
    await c.observer.onAgentMessage(c.me.id, wa(c.me.id));
    expect(listMessages(c.tmp.db, cur.id)).toHaveLength(1);
    expect(listMessages(c.tmp.db, fresh.id)).toHaveLength(0);
  });

  it('two assigned leads with the same phone → the newest one', async () => {
    const older = seedLead(c.tmp.db, { phone: PHONE, status: 'contacted', agent_id: c.me.id, created_at: '2026-01-01T00:00:00.000Z' });
    const newer = seedLead(c.tmp.db, { phone: PHONE, status: 'handed_over', agent_id: c.me.id, created_at: '2026-06-01T00:00:00.000Z' });
    await c.observer.onAgentMessage(c.me.id, wa(c.me.id));
    expect(listMessages(c.tmp.db, older.id)).toHaveLength(0);
    expect(listMessages(c.tmp.db, newer.id)).toHaveLength(1);
  });

  it.each([
    ['audio', null, '[voice note]'],
    ['image', null, '[image]'],
    ['image', 'the view from the balcony', '[image] the view from the balcony'],
    ['document', 'floor plan', '[file] floor plan'],
    ['video', null, '[file]'],
    ['sticker', null, '[file]'],
    ['other', null, '[file]'],
  ] as const)('media %s with caption %s → %s', async (media_kind, text, expected) => {
    const lead = seedLead(c.tmp.db, { phone: PHONE, status: 'contacted', agent_id: c.me.id });
    await c.observer.onAgentMessage(c.me.id, wa(c.me.id, { media_kind, text }));
    expect(listMessages(c.tmp.db, lead.id).map((m) => m.text)).toEqual([expected]);
  });
});

describe('the contacted transition', () => {
  it('the first message the agent sends to a handed_over lead sets contacted (actor agent), once', async () => {
    const lead = seedLead(c.tmp.db, { phone: PHONE, status: 'handed_over', agent_id: c.me.id });
    await c.observer.onAgentMessage(c.me.id, wa(c.me.id, { from_me: true }));
    expect(getLead(c.tmp.db, lead.id)).toMatchObject({ status: 'contacted', agent_id: c.me.id });
    await c.observer.onAgentMessage(c.me.id, wa(c.me.id, { from_me: true }));
    await c.observer.onAgentMessage(c.me.id, wa(c.me.id));
    expect(statusEvents(c, lead.id)).toEqual([{ from_status: 'handed_over', to_status: 'contacted', actor: 'agent', agent_id: c.me.id }]);
    // Same agent: no reassignment event.
    expect(c.tmp.db.prepare(`SELECT COUNT(*) FROM lead_events WHERE lead_id = ? AND type = 'assigned'`).pluck().get(lead.id)).toBe(0);
    expect(listMessages(c.tmp.db, lead.id)).toHaveLength(3);
  });

  it('a lead message to a handed_over lead does not set contacted', async () => {
    const lead = seedLead(c.tmp.db, { phone: PHONE, status: 'handed_over', agent_id: c.me.id });
    await c.observer.onAgentMessage(c.me.id, wa(c.me.id));
    expect(getLead(c.tmp.db, lead.id)!.status).toBe('handed_over');
    expect(statusEvents(c, lead.id)).toEqual([]);
  });

  it.each(['contacted', 'viewing'] as const)('an agent message to a %s lead leaves the status alone', async (status) => {
    const lead = seedLead(c.tmp.db, { phone: PHONE, status, agent_id: c.me.id });
    await c.observer.onAgentMessage(c.me.id, wa(c.me.id, { from_me: true }));
    expect(getLead(c.tmp.db, lead.id)!.status).toBe(status);
    expect(statusEvents(c, lead.id)).toEqual([]);
  });

  it('a duplicate delivery is stored once and transitions once', async () => {
    const lead = seedLead(c.tmp.db, { phone: PHONE, status: 'handed_over', agent_id: c.me.id });
    const m = wa(c.me.id, { from_me: true });
    await c.observer.onAgentMessage(c.me.id, m);
    await c.observer.onAgentMessage(c.me.id, m);
    expect(listMessages(c.tmp.db, lead.id)).toHaveLength(1);
    expect(statusEvents(c, lead.id)).toHaveLength(1);
  });

  it('an already stored wa_message_id stops before the status change', async () => {
    const lead = seedLead(c.tmp.db, { phone: PHONE, status: 'handed_over', agent_id: c.me.id });
    const m = wa(c.me.id, { from_me: true });
    c.tmp.db
      .prepare(`INSERT INTO messages (lead_id, direction, author, text, wa_message_id, created_at) VALUES (?, 'out', 'admin', 'x', ?, ?)`)
      .run(lead.id, m.wa_message_id, m.timestamp);
    await c.observer.onAgentMessage(c.me.id, m);
    expect(msgCount(c)).toBe(1);
    expect(getLead(c.tmp.db, lead.id)!.status).toBe('handed_over');
    expect(statusEvents(c, lead.id)).toEqual([]);
  });

  it('the insert and the status change share one transaction', async () => {
    const lead = seedLead(c.tmp.db, { phone: PHONE, status: 'handed_over', agent_id: c.me.id });
    c.tmp.db.exec(`CREATE TRIGGER fail_status BEFORE INSERT ON lead_events WHEN NEW.type = 'status'
      BEGIN SELECT RAISE(ABORT, 'status write failed'); END`);
    await c.observer.onAgentMessage(c.me.id, wa(c.me.id, { from_me: true }));
    expect(msgCount(c)).toBe(0);
    expect(getLead(c.tmp.db, lead.id)!.status).toBe('handed_over');
  });
});

describe('drops everything else, before storing or logging', () => {
  /** Nothing stored, no status change, and not one log line at any level. */
  async function expectDropped(agentId: number, m: WaInbound, leadId?: number, status?: LeadStatus, noDbRead = false): Promise<void> {
    const prepare = vi.spyOn(c.tmp.db, 'prepare');
    const transaction = vi.spyOn(c.tmp.db, 'transaction');
    await c.observer.onAgentMessage(agentId, m);
    if (noDbRead) {
      expect(prepare).not.toHaveBeenCalled();
      expect(transaction).not.toHaveBeenCalled();
    }
    vi.restoreAllMocks();
    expect(msgCount(c)).toBe(0);
    expect(c.cap.text()).toBe('');
    if (leadId !== undefined) {
      expect(getLead(c.tmp.db, leadId)!.status).toBe(status);
      expect(statusEvents(c, leadId)).toEqual([]);
    }
  }

  it.each(['group', 'broadcast', 'status', 'newsletter', 'other'] as const)('%s chat → dropped without touching the database', async (chat_kind) => {
    const lead = seedLead(c.tmp.db, { phone: PHONE, status: 'handed_over', agent_id: c.me.id });
    await expectDropped(c.me.id, wa(c.me.id, { chat_kind, from_me: true }), lead.id, 'handed_over', true);
  });

  it('unresolvable phone (null) → dropped without touching the database', async () => {
    await expectDropped(c.me.id, wa(c.me.id, { remote_phone: null, from_me: true }), undefined, undefined, true);
  });

  it.each([
    ['business', 'business'],
    ['another agent', 'other'],
  ] as const)('owner mismatch (%s socket) → dropped without touching the database', async (_label, which) => {
    const lead = seedLead(c.tmp.db, { phone: PHONE, status: 'handed_over', agent_id: c.me.id });
    const owner = which === 'business' ? ('business' as const) : (`agent:${c.other.id}` as const);
    await expectDropped(c.me.id, wa(c.me.id, { owner, from_me: true }), lead.id, 'handed_over', true);
  });

  it('another agent’s assigned lead → dropped', async () => {
    const lead = seedLead(c.tmp.db, { phone: PHONE, status: 'handed_over', agent_id: c.other.id });
    await expectDropped(c.me.id, wa(c.me.id, { from_me: true }), lead.id, 'handed_over');
  });

  it('a number with no lead at all → dropped', async () => {
    await expectDropped(c.me.id, wa(c.me.id, { from_me: true }));
    await expectDropped(c.me.id, wa(c.me.id));
  });

  it('a lead with that phone but no agent → dropped', async () => {
    const lead = seedLead(c.tmp.db, { phone: PHONE, status: 'handed_over' });
    await expectDropped(c.me.id, wa(c.me.id, { from_me: true }), lead.id, 'handed_over');
  });

  it('this agent’s lead with a different phone does not match', async () => {
    const lead = seedLead(c.tmp.db, { phone: '+971559999999', status: 'handed_over', agent_id: c.me.id });
    await expectDropped(c.me.id, wa(c.me.id, { from_me: true }), lead.id, 'handed_over');
  });

  it.each(['won', 'lost', 'needs_agent', 'qualified', 'new', 'chatting', 'personal'] as const)(
    'this agent’s lead in status %s → dropped',
    async (status) => {
      const lead = seedLead(c.tmp.db, { phone: PHONE, status, agent_id: c.me.id });
      await expectDropped(c.me.id, wa(c.me.id, { from_me: true }), lead.id, status);
      await expectDropped(c.me.id, wa(c.me.id), lead.id, status);
    },
  );

  it('an empty message (no text, no media) → dropped', async () => {
    const lead = seedLead(c.tmp.db, { phone: PHONE, status: 'handed_over', agent_id: c.me.id });
    await expectDropped(c.me.id, wa(c.me.id, { from_me: true, text: null, media_kind: null }), lead.id, 'handed_over');
  });
});

describe('errors', () => {
  it('a storage error after a lead matched logs only agentId, leadId and the error name, never phone or text, and does not throw', async () => {
    const lead = seedLead(c.tmp.db, { phone: PHONE, status: 'contacted', agent_id: c.me.id });
    // The SQLite error message carries both the text and the lead's phone.
    c.tmp.db.exec(`CREATE TRIGGER leak BEFORE INSERT ON messages
      BEGIN SELECT RAISE(ABORT, 'leaked ' || NEW.text || ' ' || (SELECT phone FROM leads WHERE id = NEW.lead_id)); END`);
    await expect(c.observer.onAgentMessage(c.me.id, wa(c.me.id))).resolves.toBeUndefined();
    expect(msgCount(c)).toBe(0);
    const lines = c.cap.lines();
    expect(lines).toHaveLength(1);
    const { level, time: _t, pid: _p, hostname: _h, msg: _m, ...fields } = lines[0]!;
    expect(level).toBe(50);
    expect(fields).toEqual({ agentId: c.me.id, leadId: lead.id, err: 'SqliteError' });
    expect(c.cap.text()).not.toContain('leaked');
    expectNothingPrivateLogged(c);
  });

  // Before a lead matched, the chat may be private: even "agent N had a message at T" is a leak.
  it.each([
    ['lookup (prepare) throws', 'prepare'],
    ['transaction throws', 'transaction'],
  ] as const)('a failure before any lead matched logs nothing at all: %s', async (_label, method) => {
    const lockErr = new Database.SqliteError('database is locked', 'SQLITE_BUSY');
    for (const phone of ['+971557777777', PHONE]) {
      // PHONE belongs to this agent's lead: the lookup still failed, so nothing is known yet.
      if (phone === PHONE) seedLead(c.tmp.db, { phone: PHONE, status: 'handed_over', agent_id: c.me.id });
      const spy = vi.spyOn(c.tmp.db, method).mockImplementation(() => {
        throw lockErr;
      });
      await expect(c.observer.onAgentMessage(c.me.id, wa(c.me.id, { remote_phone: phone, from_me: true }))).resolves.toBeUndefined();
      expect(spy).toHaveBeenCalled();
      spy.mockRestore();
    }
    expect(msgCount(c)).toBe(0);
    expect(c.cap.text()).toBe('');
  });
});
