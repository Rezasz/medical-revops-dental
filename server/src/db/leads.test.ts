import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { seedAgent, seedLead, tmpDb, type TmpDb } from '../../test/helpers.js';
import { AI_PAUSE_FOREVER } from '../contracts.js';
import { tx } from './core.js';
import {
  aiMayReply,
  changeLeadStatus,
  findLeadForInbound,
  getLead,
  insertLead,
  pauseAi,
  resumeAi,
  updateLeadFields,
} from './leads.js';
import { insertMessage, recentConversation } from './messages.js';
import { getSettings, setSetting } from './settings.js';

let t: TmpDb;
beforeEach(() => {
  t = tmpDb();
});
afterEach(() => t.cleanup());

const events = (leadId: number) =>
  t.db.prepare('SELECT type, from_status, to_status, agent_id, actor FROM lead_events WHERE lead_id = ? ORDER BY id').all(leadId);

describe('insertLead', () => {
  it('writes a created event and ignores a repeated (source, external_id)', () => {
    const a = insertLead(t.db, { source: 'bayut', external_id: 'B-1', phone: '+971501234567', raw_payload: { x: 1 } });
    expect(a?.status).toBe('new');
    expect(insertLead(t.db, { source: 'bayut', external_id: 'B-1', phone: '+971501234567' })).toBeNull();
    expect(t.db.prepare('SELECT COUNT(*) FROM leads').pluck().get()).toBe(1);
    expect(events(a!.id)).toEqual([{ type: 'created', from_status: null, to_status: 'new', agent_id: null, actor: 'system' }]);
    expect(a).not.toHaveProperty('raw_payload');
  });
});

describe('changeLeadStatus', () => {
  it('changes status and writes a status event', () => {
    const lead = seedLead(t.db, { status: 'new' });
    const r = changeLeadStatus(t.db, lead.id, 'chatting', 'ai');
    expect(r).toEqual({ from: 'new', to: 'chatting', changed: true });
    expect(getLead(t.db, lead.id)?.status).toBe('chatting');
    expect(events(lead.id).at(-1)).toEqual({ type: 'status', from_status: 'new', to_status: 'chatting', agent_id: null, actor: 'ai' });
  });

  it('writes assigned + status events when an agent is given', () => {
    const agent = seedAgent(t.db);
    const lead = seedLead(t.db, { status: 'qualified' });
    changeLeadStatus(t.db, lead.id, 'handed_over', 'admin', agent.id);
    expect(getLead(t.db, lead.id)?.agent_id).toBe(agent.id);
    expect(events(lead.id).slice(-2)).toEqual([
      { type: 'assigned', from_status: null, to_status: null, agent_id: agent.id, actor: 'admin' },
      { type: 'status', from_status: 'qualified', to_status: 'handed_over', agent_id: agent.id, actor: 'admin' },
    ]);
  });

  it('is a no-op without an event when nothing changes', () => {
    const lead = seedLead(t.db, { status: 'chatting' });
    const before = events(lead.id).length;
    expect(changeLeadStatus(t.db, lead.id, 'chatting', 'ai').changed).toBe(false);
    expect(events(lead.id)).toHaveLength(before);
  });

  it('rolls back with the surrounding transaction', () => {
    const lead = seedLead(t.db, { status: 'new' });
    const before = events(lead.id).length;
    expect(() =>
      tx(t.db, (db) => {
        changeLeadStatus(db, lead.id, 'chatting', 'ai');
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(getLead(t.db, lead.id)?.status).toBe('new');
    expect(events(lead.id)).toHaveLength(before);
  });

  it('lead_events is append-only', () => {
    const lead = seedLead(t.db);
    expect(() => t.db.prepare('UPDATE lead_events SET actor = ? WHERE lead_id = ?').run('admin', lead.id)).toThrow(/append-only/);
    expect(() => t.db.prepare('DELETE FROM lead_events WHERE lead_id = ?').run(lead.id)).toThrow(/append-only/);
  });

  it('updateLeadFields refuses status and agent_id', () => {
    const lead = seedLead(t.db);
    expect(() => updateLeadFields(t.db, lead.id, { status: 'won' } as never)).toThrow(/not allowed/);
  });
});

describe('AI pause rule', () => {
  it('pauses, resumes and records events', () => {
    const lead = seedLead(t.db, { status: 'chatting' });
    pauseAi(t.db, lead.id, AI_PAUSE_FOREVER, 'system');
    expect(aiMayReply(getLead(t.db, lead.id)!)).toBe(false);
    resumeAi(t.db, lead.id, 'admin');
    expect(aiMayReply(getLead(t.db, lead.id)!)).toBe(true);
    expect(events(lead.id).map((e) => (e as { type: string }).type)).toEqual(['created', 'ai_paused', 'ai_resumed']);
  });

  it('never replies to personal, won or lost; a past pause has expired', () => {
    for (const status of ['personal', 'won', 'lost'] as const) expect(aiMayReply({ status, ai_paused_until: null })).toBe(false);
    expect(aiMayReply({ status: 'chatting', ai_paused_until: '2000-01-01T00:00:00.000Z' })).toBe(true);
  });
});

describe('findLeadForInbound', () => {
  const phone = '+971501111111';
  it('none when the phone is unknown', () => {
    expect(findLeadForInbound(t.db, phone).kind).toBe('none');
  });
  it('joins the newest open lead and skips won/lost', () => {
    const old = seedLead(t.db, { phone, status: 'chatting', created_at: '2026-01-01T00:00:00.000Z' });
    seedLead(t.db, { phone, status: 'won', created_at: '2026-02-01T00:00:00.000Z' });
    const m = findLeadForInbound(t.db, phone);
    expect(m.kind === 'open' && m.lead.id).toBe(old.id);
  });
  it('never joins a demo lead, so a real message from that number starts a real lead', () => {
    seedLead(t.db, { phone, status: 'chatting', demo: true });
    expect(findLeadForInbound(t.db, phone).kind).toBe('none');
    seedLead(t.db, { phone, status: 'personal', demo: true, created_at: '2030-01-01T00:00:00.000Z' });
    expect(findLeadForInbound(t.db, phone).kind).toBe('none');
    // A closed real lead is newest: the open demo lead behind it is still not joined.
    seedLead(t.db, { phone, status: 'lost', created_at: '2031-01-01T00:00:00.000Z' });
    expect(findLeadForInbound(t.db, phone).kind).toBe('none');
  });
  it('none when every lead is closed', () => {
    seedLead(t.db, { phone, status: 'lost' });
    expect(findLeadForInbound(t.db, phone).kind).toBe('none');
  });
  it('personal when the newest lead is personal', () => {
    seedLead(t.db, { phone, status: 'chatting', created_at: '2026-01-01T00:00:00.000Z' });
    const p = seedLead(t.db, { phone, status: 'personal', created_at: '2026-02-01T00:00:00.000Z' });
    const m = findLeadForInbound(t.db, phone);
    expect(m.kind === 'personal' && m.lead.id).toBe(p.id);
  });
});

describe('messages', () => {
  it('drops a duplicate wa_message_id', () => {
    const lead = seedLead(t.db);
    expect(insertMessage(t.db, { lead_id: lead.id, direction: 'in', author: 'lead', text: 'hi', wa_message_id: 'W1' })).not.toBeNull();
    expect(insertMessage(t.db, { lead_id: lead.id, direction: 'in', author: 'lead', text: 'hi', wa_message_id: 'W1' })).toBeNull();
  });
  it('recentConversation leaves out agent-chat messages and keeps the last N oldest-first', () => {
    const agent = seedAgent(t.db);
    const lead = seedLead(t.db);
    for (let i = 0; i < 5; i++) insertMessage(t.db, { lead_id: lead.id, direction: 'in', author: 'lead', text: `m${i}`, created_at: `2026-01-01T00:00:0${i}.000Z` });
    insertMessage(t.db, { lead_id: lead.id, direction: 'out', author: 'agent', agent_id: agent.id, text: 'private', created_at: '2026-01-01T00:00:09.000Z' });
    expect(recentConversation(t.db, lead.id, 3).map((m) => m.text)).toEqual(['m2', 'm3', 'm4']);
  });
});

describe('settings', () => {
  it('has defaults and round-trips values', () => {
    expect(getSettings(t.db)).toEqual({ llm_provider: 'openai', llm_model: 'gpt-test', auto_assign_round_robin: false, ignore_numbers: [] });
    setSetting(t.db, 'auto_assign_round_robin', true);
    setSetting(t.db, 'ignore_numbers', ['+971500000009']);
    expect(getSettings(t.db).auto_assign_round_robin).toBe(true);
    expect(getSettings(t.db).ignore_numbers).toEqual(['+971500000009']);
  });
});
