import { afterEach, describe, expect, it } from 'vitest';
import type { Agent, AssignResult, LeadDetail, LeadEvent, LeadListItem, LeadStatus } from '../contracts.js';
import { createPlaybook, ensureSeedPlaybooks } from '../ai/index.js';
import { changeLeadStatus, getLead, insertMessage, updateLeadFields } from '../db/index.js';
import {
  authCookie,
  buildTestApp,
  captureLogger,
  fakeBitrix,
  fakeHandover,
  seedAgent,
  seedLead,
  seedPlaybook,
  type TestApp,
} from '../../test/helpers.js';

let t: TestApp | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
});

async function setup(overrides: Parameters<typeof buildTestApp>[0] = {}) {
  t = await buildTestApp(overrides);
  ensureSeedPlaybooks(t.db);
  const admin = authCookie(t.app, t.db, { role: 'admin' });
  const agentCookie = (a: Agent) => authCookie(t!.app, t!.db, { role: 'agent', agent_id: a.id });
  return { t, admin, agentCookie };
}

const events = (db: TestApp['db'], leadId: number) =>
  db.prepare('SELECT * FROM lead_events WHERE lead_id = ? ORDER BY id').all(leadId) as LeadEvent[];
const post = (cookie: string, url: string, payload?: object) =>
  t!.app.inject({ method: 'POST', url, headers: { cookie }, ...(payload ? { payload } : {}) });
const list = async (cookie: string, query = ''): Promise<LeadListItem[]> =>
  (await t!.app.inject({ url: `/api/leads${query}`, headers: { cookie } })).json<LeadListItem[]>();

describe('lead routes need a session', () => {
  it('401 for every route when signed out', async () => {
    const { t } = await setup();
    const lead = seedLead(t.db);
    const routes = [
      ['GET', '/api/leads'],
      ['GET', `/api/leads/${lead.id}`],
      ['POST', `/api/leads/${lead.id}/pause-ai`],
      ['POST', `/api/leads/${lead.id}/resume-ai`],
      ['POST', `/api/leads/${lead.id}/assign`],
      ['POST', `/api/leads/${lead.id}/messages`],
      ['POST', `/api/leads/${lead.id}/personal`],
      ['POST', `/api/leads/${lead.id}/bitrix-retry`],
      ['POST', `/api/leads/${lead.id}/status`],
    ] as const;
    for (const [method, url] of routes) {
      expect((await t.app.inject({ method, url })).statusCode, `${method} ${url}`).toBe(401);
    }
  });
});

describe('admin-only actions', () => {
  it('an agent gets 403 on their own lead and nothing happens', async () => {
    const { t, agentCookie } = await setup();
    const agent = seedAgent(t.db);
    const other = seedAgent(t.db);
    const lead = seedLead(t.db, { status: 'handed_over', agent_id: agent.id, bitrix_sync_error: 'x' });
    const cookie = agentCookie(agent);
    const before = events(t.db, lead.id);

    const attempts: [string, object | undefined][] = [
      ['pause-ai', undefined],
      ['resume-ai', undefined],
      ['assign', { agent_id: other.id }],
      ['messages', { text: 'hello from the agent' }],
      ['personal', undefined],
      ['bitrix-retry', undefined],
    ];
    for (const [action, payload] of attempts) {
      const res = await post(cookie, `/api/leads/${lead.id}/${action}`, payload);
      expect(res.statusCode, action).toBe(403);
      expect(res.json()).toEqual({ error: 'forbidden' });
    }
    expect(events(t.db, lead.id)).toEqual(before);
    expect(getLead(t.db, lead.id)).toMatchObject({ status: 'handed_over', ai_paused_until: null, agent_id: agent.id });
    expect(t.deps.handover.assigned).toEqual([]);
    expect(t.deps.waSender.sent).toEqual([]);
    expect(t.deps.bitrix.calls).toEqual([]);
  });
});

describe('GET /api/leads (admin)', () => {
  it('lists every lead newest activity first with agent name, last message and pause flag', async () => {
    const { t, admin } = await setup();
    const agent = seedAgent(t.db, { first_name: 'Amal', last_name: 'Nasser' });
    const a = seedLead(t.db, { status: 'handed_over', agent_id: agent.id });
    const b = seedLead(t.db, { ai_paused_until: new Date(Date.now() + 3_600_000).toISOString() });
    insertMessage(t.db, { lead_id: a.id, direction: 'in', author: 'lead', text: 'first', created_at: '2026-01-01T10:00:00.000Z' });
    insertMessage(t.db, { lead_id: a.id, direction: 'out', author: 'ai', text: 'latest', created_at: '2026-01-01T10:05:00.000Z' });
    const items = await list(admin);
    expect(items.map((i) => i.id).sort()).toEqual([a.id, b.id].sort());
    const ia = items.find((i) => i.id === a.id)!;
    expect(ia).toMatchObject({ agent_name: 'Amal Nasser', last_message_text: 'latest', last_message_at: '2026-01-01T10:05:00.000Z', ai_paused: false });
    expect(items.find((i) => i.id === b.id)).toMatchObject({ agent_name: null, last_message_text: null, ai_paused: true });
  });

  it('never returns raw_payload, in the list or the detail', async () => {
    const { t, admin } = await setup();
    const lead = seedLead(t.db);
    t.db.prepare('UPDATE leads SET raw_payload = ? WHERE id = ?').run('{"secret":"RAW-PORTAL-BLOB"}', lead.id);
    const l = await t.app.inject({ url: '/api/leads', headers: { cookie: admin } });
    const d = await t.app.inject({ url: `/api/leads/${lead.id}`, headers: { cookie: admin } });
    for (const res of [l, d]) {
      expect(res.statusCode).toBe(200);
      expect(res.body).not.toContain('RAW-PORTAL-BLOB');
      expect(res.body).not.toContain('raw_payload');
    }
  });

  it('filters by category, status, source, needs_agent and attention', async () => {
    const { t, admin } = await setup();
    const rental = seedLead(t.db, { category: 'rental', source: 'bayut', status: 'chatting' });
    const offplan = seedLead(t.db, { category: 'offplan', source: 'whatsapp', status: 'needs_agent' });
    const flagged = seedLead(t.db, { category: 'offplan', source: 'propertyfinder', status: 'chatting', attention_reason: 'ai_error: boom' });
    const ids = async (q: string) => (await list(admin, q)).map((i) => i.id).sort();
    expect(await ids('?category=rental')).toEqual([rental.id]);
    expect(await ids('?category=offplan')).toEqual([offplan.id, flagged.id].sort());
    expect(await ids('?status=chatting')).toEqual([rental.id, flagged.id].sort());
    expect(await ids('?source=whatsapp')).toEqual([offplan.id]);
    expect(await ids('?needs_agent=1')).toEqual([offplan.id]);
    expect(await ids('?attention=1')).toEqual([flagged.id]);
    expect(await ids('?category=offplan&status=chatting&source=propertyfinder')).toEqual([flagged.id]);
  });

  it('filters by a lead type the admin added', async () => {
    const { admin } = await setup();
    createPlaybook(t!.db, { label: 'Commercial', when_to_use: 'Offices.' });
    const shop = seedLead(t!.db, { category: 'commercial' });
    seedLead(t!.db, { category: 'rental' });
    const res = await t!.app.inject({ url: '/api/leads?category=commercial', headers: { cookie: admin } });
    expect(res.json<LeadListItem[]>().map((l) => l.id)).toEqual([shop.id]);
  });

  it('rejects unknown filter values', async () => {
    const { admin } = await setup();
    for (const q of ['?category=villa', '?status=open', '?source=email', '?needs_agent=0']) {
      const res = await t!.app.inject({ url: `/api/leads${q}`, headers: { cookie: admin } });
      expect(res.statusCode, q).toBe(400);
    }
  });

  it('searches by name or phone in any common spelling, and treats % and _ literally', async () => {
    const { t, admin } = await setup();
    const sara = seedLead(t.db, { name: 'Sara Al Mansoori', phone: '+971501234567' });
    const omar = seedLead(t.db, { name: 'Omar_100%', phone: '+971559876543' });
    const ids = async (q: string) => (await list(admin, `?q=${encodeURIComponent(q)}`)).map((i) => i.id);
    expect(await ids('mansoori')).toEqual([sara.id]);
    expect(await ids('+971501234567')).toEqual([sara.id]);
    expect(await ids('050 123 4567')).toEqual([sara.id]);
    expect(await ids('0501234')).toEqual([sara.id]);
    expect(await ids('987654')).toEqual([omar.id]);
    expect(await ids('_100%')).toEqual([omar.id]);
    expect(await ids('%')).toEqual([omar.id]);
    expect(await ids('nobody')).toEqual([]);
  });
});

describe('agent access to leads', () => {
  it('lists only the agent\'s own leads in every assigned status, including a search that would match others', async () => {
    const { t, agentCookie } = await setup();
    const me = seedAgent(t.db);
    const other = seedAgent(t.db);
    const mine = (['handed_over', 'contacted', 'viewing', 'won', 'lost'] as LeadStatus[]).map((status) =>
      seedLead(t.db, { status, agent_id: me.id, name: 'Shared Name' }),
    );
    const theirs = seedLead(t.db, { status: 'handed_over', agent_id: other.id, name: 'Shared Name' });
    const unassigned = seedLead(t.db, { status: 'needs_agent', name: 'Shared Name' });
    const cookie = agentCookie(me);

    expect((await list(cookie)).map((i) => i.id).sort()).toEqual(mine.map((l) => l.id).sort());
    expect((await list(cookie, '?q=Shared')).map((i) => i.id).sort()).toEqual(mine.map((l) => l.id).sort());
    expect((await list(cookie, '?status=won')).map((i) => i.id)).toEqual([mine[3]!.id]);
    expect(await list(cookie, '?needs_agent=1')).toEqual([]);
    const all = (await list(cookie)).map((i) => i.id);
    expect(all).not.toContain(theirs.id);
    expect(all).not.toContain(unassigned.id);
  });

  it('shows the AI conversation and the agent\'s own chat, never another agent\'s', async () => {
    const { t, agentCookie } = await setup();
    const me = seedAgent(t.db);
    const previous = seedAgent(t.db);
    const lead = seedLead(t.db, { status: 'handed_over', agent_id: me.id, category: 'rental' });
    seedPlaybook(t.db, 'rental');
    const at = (n: number) => `2026-02-01T10:0${n}:00.000Z`;
    insertMessage(t.db, { lead_id: lead.id, direction: 'in', author: 'lead', text: 'hi', created_at: at(1) });
    insertMessage(t.db, { lead_id: lead.id, direction: 'out', author: 'ai', text: 'ai reply', created_at: at(2) });
    insertMessage(t.db, { lead_id: lead.id, direction: 'out', author: 'agent', agent_id: previous.id, text: 'PREVIOUS-AGENT-CHAT', created_at: at(3) });
    insertMessage(t.db, { lead_id: lead.id, direction: 'out', author: 'agent', agent_id: me.id, text: 'my own chat', created_at: at(4) });
    insertMessage(t.db, { lead_id: lead.id, direction: 'out', author: 'agent', agent_id: previous.id, text: 'PREVIOUS-AGENT-LATEST', created_at: at(5) });

    const cookie = agentCookie(me);
    const res = await t.app.inject({ url: `/api/leads/${lead.id}`, headers: { cookie } });
    expect(res.statusCode).toBe(200);
    const detail = res.json<LeadDetail>();
    expect(detail.messages.map((m) => m.text)).toEqual(['hi', 'ai reply', 'my own chat']);
    expect(detail.fields.map((f) => f.key)).toEqual(['area', 'budget', 'name', 'timeline']);
    expect(detail.agent).toMatchObject({ id: me.id });
    expect(res.body).not.toContain('PREVIOUS-AGENT');
    expect((await list(cookie))[0]!.last_message_text).toBe('my own chat');

    // The admin sees everything.
    const admin = authCookie(t.app, t.db, { role: 'admin' });
    const full = (await t.app.inject({ url: `/api/leads/${lead.id}`, headers: { cookie: admin } })).json<LeadDetail>();
    expect(full.messages).toHaveLength(5);
    expect((await list(admin))[0]!.last_message_text).toBe('PREVIOUS-AGENT-LATEST');
  });

  it('answers 404, not 403, for another agent\'s, an unassigned and a missing lead', async () => {
    const { t, agentCookie } = await setup();
    const me = seedAgent(t.db);
    const other = seedAgent(t.db);
    const theirs = seedLead(t.db, { status: 'handed_over', agent_id: other.id });
    const unassigned = seedLead(t.db, { status: 'qualified' });
    const cookie = agentCookie(me);
    for (const id of [theirs.id, unassigned.id, 99999, 'abc']) {
      expect((await t.app.inject({ url: `/api/leads/${id}`, headers: { cookie } })).statusCode, `GET ${id}`).toBe(404);
      const s = await post(cookie, `/api/leads/${id}/status`, { status: 'contacted' });
      expect(s.statusCode, `status ${id}`).toBe(404);
      expect(s.json()).toEqual({ error: 'not_found' });
    }
    expect(getLead(t.db, theirs.id)!.status).toBe('handed_over');
    expect(events(t.db, theirs.id).filter((e) => e.type === 'status')).toEqual([]);
    expect(t.deps.bitrix.calls).toEqual([]);
  });
});

describe('POST /api/leads/:id/status', () => {
  it('lets an agent move their own lead, records the event and adds a Bitrix comment', async () => {
    const { t, agentCookie } = await setup();
    const me = seedAgent(t.db);
    const lead = seedLead(t.db, { status: 'handed_over', agent_id: me.id, bitrix_lead_id: '77' });
    const res = await post(agentCookie(me), `/api/leads/${lead.id}/status`, { status: 'contacted' });
    expect(res.statusCode).toBe(200);
    expect(res.json<LeadDetail>().lead.status).toBe('contacted');
    const ev = events(t.db, lead.id).filter((e) => e.type === 'status' && e.to_status === 'contacted');
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ actor: 'agent', from_status: 'handed_over', agent_id: me.id });
    expect(events(t.db, lead.id).some((e) => e.type === 'assigned' && e.actor === 'agent')).toBe(false);
    expect(t.deps.bitrix.calls).toEqual([{ op: 'addComment', args: [lead.id, expect.stringContaining('contacted')] }]);
  });

  it('accepts exactly contacted, viewing, won and lost', async () => {
    const { t, agentCookie } = await setup();
    const me = seedAgent(t.db);
    const lead = seedLead(t.db, { status: 'handed_over', agent_id: me.id });
    const cookie = agentCookie(me);
    for (const status of ['viewing', 'won', 'lost', 'contacted']) {
      expect((await post(cookie, `/api/leads/${lead.id}/status`, { status })).statusCode, status).toBe(200);
    }
    for (const status of ['new', 'chatting', 'qualified', 'needs_agent', 'handed_over', 'personal', 'bogus']) {
      expect((await post(cookie, `/api/leads/${lead.id}/status`, { status })).statusCode, status).toBe(400);
    }
    expect((await post(cookie, `/api/leads/${lead.id}/status`, {})).statusCode).toBe(400);
    expect(getLead(t.db, lead.id)!.status).toBe('contacted');
  });

  it('adds no comment when the status did not change', async () => {
    const { t, agentCookie } = await setup();
    const me = seedAgent(t.db);
    const lead = seedLead(t.db, { status: 'viewing', agent_id: me.id });
    expect((await post(agentCookie(me), `/api/leads/${lead.id}/status`, { status: 'viewing' })).statusCode).toBe(200);
    expect(t.deps.bitrix.calls).toEqual([]);
    expect(events(t.db, lead.id).filter((e) => e.type === 'status')).toHaveLength(0);
  });

  it('succeeds and logs only the lead id when the Bitrix comment fails', async () => {
    const cap = captureLogger();
    const bitrix = fakeBitrix();
    bitrix.addComment = async () => {
      throw new Error('bitrix is down');
    };
    const { t, agentCookie } = await setup({ bitrix, log: cap.log });
    const me = seedAgent(t.db);
    const lead = seedLead(t.db, { status: 'handed_over', agent_id: me.id });
    const res = await post(agentCookie(me), `/api/leads/${lead.id}/status`, { status: 'won' });
    expect(res.statusCode).toBe(200);
    await new Promise((r) => setImmediate(r));
    const line = cap.lines().find((l) => l['msg'] === 'bitrix status comment failed');
    expect(line).toMatchObject({ leadId: lead.id });
    expect(cap.text()).not.toContain('Status changed to');
  });

  it('lets the admin use it too, recorded as the admin and without assigning', async () => {
    const { t, admin } = await setup();
    const agent = seedAgent(t.db);
    const lead = seedLead(t.db, { status: 'handed_over', agent_id: agent.id });
    const res = await post(admin, `/api/leads/${lead.id}/status`, { status: 'lost' });
    expect(res.statusCode).toBe(200);
    expect(getLead(t.db, lead.id)).toMatchObject({ status: 'lost', agent_id: agent.id });
    expect(events(t.db, lead.id).filter((e) => e.to_status === 'lost')[0]).toMatchObject({ actor: 'admin' });
    expect((await post(admin, '/api/leads/9999/status', { status: 'lost' })).statusCode).toBe(404);
  });
});

describe('pause and resume AI', () => {
  it('pause sets ai_paused_until AI_PAUSE_HOURS ahead and records the event', async () => {
    const { t, admin } = await setup();
    const lead = seedLead(t.db, { status: 'chatting' });
    const before = Date.now();
    const res = await post(admin, `/api/leads/${lead.id}/pause-ai`);
    expect(res.statusCode).toBe(200);
    const detail = res.json<LeadDetail>();
    expect(detail.ai_paused).toBe(true);
    const until = Date.parse(detail.lead.ai_paused_until!);
    expect(until).toBeGreaterThanOrEqual(before + 12 * 3_600_000 - 1000);
    expect(until).toBeLessThanOrEqual(Date.now() + 12 * 3_600_000 + 1000);
    expect(events(t.db, lead.id).filter((e) => e.type === 'ai_paused')).toMatchObject([{ actor: 'admin' }]);
  });

  it('resume clears the pause and records the event', async () => {
    const { t, admin } = await setup();
    const lead = seedLead(t.db, { status: 'chatting', ai_paused_until: '9999-12-31T00:00:00.000Z' });
    const res = await post(admin, `/api/leads/${lead.id}/resume-ai`);
    expect(res.json<LeadDetail>()).toMatchObject({ ai_paused: false, lead: { ai_paused_until: null, status: 'chatting' } });
    expect(events(t.db, lead.id).filter((e) => e.type === 'ai_resumed')).toMatchObject([{ actor: 'admin' }]);
  });

  it('resume on a personal lead moves it to chatting', async () => {
    const { t, admin } = await setup();
    const lead = seedLead(t.db, { status: 'personal' });
    const res = await post(admin, `/api/leads/${lead.id}/resume-ai`);
    expect(res.json<LeadDetail>().lead.status).toBe('chatting');
    expect(events(t.db, lead.id).filter((e) => e.type === 'status')).toMatchObject([
      { from_status: 'personal', to_status: 'chatting', actor: 'admin' },
    ]);
  });

  it('404 for a missing lead', async () => {
    const { admin } = await setup();
    expect((await post(admin, '/api/leads/999/pause-ai')).statusCode).toBe(404);
    expect((await post(admin, '/api/leads/999/resume-ai')).statusCode).toBe(404);
  });
});

describe('POST /api/leads/:id/assign', () => {
  it('calls Handover.assign as admin and returns the fresh detail', async () => {
    const handover = fakeHandover();
    const { t, admin } = await setup({ handover });
    const agent = seedAgent(t.db, { first_name: 'Amal' });
    const lead = seedLead(t.db, { status: 'needs_agent' });
    handover.assign = async (leadId, agentId, actor) => {
      handover.assigned.push({ leadId, agentId, actor });
      changeLeadStatus(t.db, leadId, 'handed_over', actor, agentId);
      return { ok: true };
    };
    const res = await post(admin, `/api/leads/${lead.id}/assign`, { agent_id: agent.id });
    expect(res.statusCode).toBe(200);
    expect(handover.assigned).toEqual([{ leadId: lead.id, agentId: agent.id, actor: 'admin' }]);
    expect(res.json<LeadDetail>()).toMatchObject({ lead: { status: 'handed_over', agent_id: agent.id }, agent: { first_name: 'Amal' } });
  });

  it('maps Handover errors to HTTP statuses', async () => {
    const cases: [string, number][] = [
      ['lead_not_found', 404],
      ['agent_not_found', 404],
      ['agent_inactive', 409],
      ['lead_closed', 409],
      ['whatsapp_not_linked', 409],
      ['agent_send_failed', 502],
    ];
    const handover = fakeHandover();
    const { t, admin } = await setup({ handover });
    const agent = seedAgent(t.db);
    const lead = seedLead(t.db);
    for (const [error, status] of cases) {
      const result: AssignResult = { ok: false, error };
      handover.assign = async () => result;
      const res = await post(admin, `/api/leads/${lead.id}/assign`, { agent_id: agent.id });
      expect(res.statusCode, error).toBe(status);
      expect(res.json()).toEqual({ error });
    }
  });

  it('validates the body and the lead', async () => {
    const { t, admin } = await setup();
    const lead = seedLead(t.db);
    for (const payload of [{}, { agent_id: 'x' }, { agent_id: 0 }, { agent_id: 1.5 }]) {
      expect((await post(admin, `/api/leads/${lead.id}/assign`, payload)).statusCode).toBe(400);
    }
    expect((await post(admin, '/api/leads/999/assign', { agent_id: 1 })).statusCode).toBe(404);
    expect(t.deps.handover.assigned).toEqual([]);
  });
});

describe('POST /api/leads/:id/messages (send as admin)', () => {
  it('sends as admin, stores the message and pauses the AI', async () => {
    const { t, admin } = await setup();
    const lead = seedLead(t.db, { status: 'chatting' });
    const res = await post(admin, `/api/leads/${lead.id}/messages`, { text: '  Hello, this is Prima  ' });
    expect(res.statusCode).toBe(200);
    expect(t.deps.waSender.sent).toEqual([{ to: lead.phone, text: 'Hello, this is Prima', lead_id: lead.id, author: 'admin' }]);
    const detail = res.json<LeadDetail>();
    expect(detail.messages.filter((m) => m.author === 'admin')).toHaveLength(1);
    expect(detail.ai_paused).toBe(true);
    expect(events(t.db, lead.id).filter((e) => e.type === 'ai_paused')).toHaveLength(1);
  });

  it('answers 409 with the send error and does not pause when the send fails', async () => {
    const { t, admin } = await setup();
    const lead = seedLead(t.db, { status: 'chatting' });
    t.deps.waSender.linked = false;
    const res = await post(admin, `/api/leads/${lead.id}/messages`, { text: 'hello' });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'not_linked' });
    t.deps.waSender.linked = true;
    t.deps.waSender.notOnWhatsApp.add(lead.phone);
    const res2 = await post(admin, `/api/leads/${lead.id}/messages`, { text: 'hello' });
    expect(res2.json()).toEqual({ error: 'not_on_whatsapp' });
    expect(getLead(t.db, lead.id)!.ai_paused_until).toBeNull();
    expect(events(t.db, lead.id).filter((e) => e.type === 'ai_paused')).toEqual([]);
  });

  it('rejects empty and oversized text, and unknown leads', async () => {
    const { t, admin } = await setup();
    const lead = seedLead(t.db);
    for (const text of ['', '   ', 'x'.repeat(4001)]) {
      expect((await post(admin, `/api/leads/${lead.id}/messages`, { text })).statusCode).toBe(400);
    }
    expect((await post(admin, `/api/leads/${lead.id}/messages`, {})).statusCode).toBe(400);
    expect((await post(admin, '/api/leads/999/messages', { text: 'hi' })).statusCode).toBe(404);
    expect(t.deps.waSender.sent).toEqual([]);
  });

  it('does not log the message text', async () => {
    const cap = captureLogger();
    const { t, admin } = await setup({ log: cap.log });
    const lead = seedLead(t.db);
    await post(admin, `/api/leads/${lead.id}/messages`, { text: 'SECRET-BODY-TEXT' });
    expect(cap.text()).not.toContain('SECRET-BODY-TEXT');
  });
});

describe('POST /api/leads/:id/personal', () => {
  it('marks the lead personal and clears "Needs you"', async () => {
    const { t, admin } = await setup();
    const lead = seedLead(t.db, { status: 'chatting', attention_reason: 'ai_error: boom' });
    const res = await post(admin, `/api/leads/${lead.id}/personal`);
    expect(res.statusCode).toBe(200);
    expect(res.json<LeadDetail>().lead).toMatchObject({ status: 'personal', attention_reason: null });
    expect(events(t.db, lead.id).filter((e) => e.type === 'status')).toMatchObject([{ from_status: 'chatting', to_status: 'personal', actor: 'admin' }]);
    expect((await post(admin, '/api/leads/999/personal')).statusCode).toBe(404);
  });
});

describe('POST /api/leads/:id/bitrix-retry', () => {
  it('runs ensureLead before qualification and returns the cleared sync error', async () => {
    const bitrix = fakeBitrix();
    const { t, admin } = await setup({ bitrix });
    const lead = seedLead(t.db, { status: 'chatting', bitrix_sync_error: 'timeout' });
    const orig = bitrix.ensureLead;
    bitrix.ensureLead = async (id, m) => {
      await orig(id, m);
      updateLeadFields(t.db, id, { bitrix_sync_error: null, bitrix_lead_id: '55' });
    };
    const res = await post(admin, `/api/leads/${lead.id}/bitrix-retry`);
    expect(res.statusCode).toBe(200);
    expect(bitrix.calls.map((c) => c.op)).toEqual(['ensureLead']);
    expect(res.json<LeadDetail>().lead).toMatchObject({ bitrix_sync_error: null, bitrix_lead_id: '55' });
  });

  it('runs onQualified from qualified onwards', async () => {
    const { t, admin } = await setup();
    for (const status of ['qualified', 'needs_agent', 'handed_over', 'contacted', 'won'] as LeadStatus[]) {
      const lead = seedLead(t.db, { status, bitrix_sync_error: 'x' });
      expect((await post(admin, `/api/leads/${lead.id}/bitrix-retry`)).statusCode).toBe(200);
      expect(t.deps.bitrix.calls.at(-1), status).toEqual({ op: 'onQualified', args: [lead.id] });
    }
    expect(t.deps.bitrix.calls.map((c) => c.op)).not.toContain('ensureLead');
  });

  it('404 for a missing lead', async () => {
    const { t, admin } = await setup();
    expect((await post(admin, '/api/leads/999/bitrix-retry')).statusCode).toBe(404);
    expect(t.deps.bitrix.calls).toEqual([]);
  });
});

describe('demo leads', () => {
  it('every action answers 409 demo_lead and nothing is sent, synced or changed', async () => {
    const { t, admin } = await setup();
    const agent = seedAgent(t.db);
    const lead = seedLead(t.db, { status: 'chatting', demo: true, ai_paused_until: null });
    const eventsBefore = events(t.db, lead.id).length;
    const actions: [string, object | undefined][] = [
      ['pause-ai', undefined],
      ['resume-ai', undefined],
      ['assign', { agent_id: agent.id }],
      ['messages', { text: 'Hello' }],
      ['personal', undefined],
      ['bitrix-retry', undefined],
      ['status', { status: 'won' }],
    ];
    for (const [action, payload] of actions) {
      const res = await post(admin, `/api/leads/${lead.id}/${action}`, payload);
      expect(res.statusCode, action).toBe(409);
      expect(res.json<{ error: string }>().error, action).toBe('demo_lead');
    }
    expect(t.deps.waSender.sent).toEqual([]);
    expect(t.deps.bitrix.calls).toEqual([]);
    expect((t.deps.handover as ReturnType<typeof fakeHandover>).assigned).toEqual([]);
    expect(getLead(t.db, lead.id)).toMatchObject({ status: 'chatting', agent_id: null, ai_paused_until: null, demo: true });
    expect(events(t.db, lead.id)).toHaveLength(eventsBefore);
  });

  it('reads like any lead, with demo set', async () => {
    const { t, admin } = await setup();
    const lead = seedLead(t.db, { demo: true });
    const real = seedLead(t.db);
    const items = await list(admin);
    expect(items.find((l) => l.id === lead.id)?.demo).toBe(true);
    expect(items.find((l) => l.id === real.id)?.demo).toBe(false);
    const res = await t.app.inject({ url: `/api/leads/${lead.id}`, headers: { cookie: admin } });
    expect(res.json<LeadDetail>().lead.demo).toBe(true);
  });
});
