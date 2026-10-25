import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PortalSource } from '../contracts.js';
import type { AppDeps } from '../deps.js';
import { changeLeadStatus, getLead, insertMessage, listMessages, pauseAiForHours, type Db } from '../db/index.js';
import { captureLogger, makeDeps, seedLead, seedPlaybook, type TestDeps, type TmpDb } from '../../test/helpers.js';
import { createPortals, OPENING_MAX_RETRIES, OPENING_RETRY_MS, type NormalisedPortalLead, type PortalsService } from './index.js';
import type { PortalParser } from './types.js';

// These tests feed our own NormalisedPortalLead through the service. No provider payload shape is
// typed here: the real parsers wait for captured fixtures (see bayut.test.ts, propertyfinder.test.ts).

let tmp: TmpDb | undefined;

function normalised(over: Partial<NormalisedPortalLead> = {}): NormalisedPortalLead {
  return {
    source: 'bayut',
    external_id: 'ext-1',
    name: 'Sara Khan',
    phone: '+971501234567',
    email: 'sara@example.test',
    message: 'Is this still available?',
    listing_ref: 'Marina Tower 1204',
    portal_agent_ref: 'id=77;email=Agent@Prima.Test',
    category: 'offplan',
    ...over,
  };
}

function setup(opts: { random?: () => number; parsers?: Record<PortalSource, PortalParser>; log?: TestDeps['log'] } = {}) {
  const made = makeDeps(opts.log ? { log: opts.log } : {});
  tmp = made.tmp;
  const deps = made.deps;
  const portals: PortalsService = createPortals(deps, { random: opts.random ?? (() => 0), parsers: opts.parsers });
  // Same object seen as AppDeps: the fake-typed view keeps its `portals` fake type.
  const appDeps: AppDeps = deps;
  appDeps.portals = portals;
  seedPlaybook(deps.db, 'offplan');
  return { deps, portals, db: deps.db as Db };
}

const count = (db: Db, table: string): number => db.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get() as number;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  tmp?.cleanup();
  tmp = undefined;
});

describe('ingestNormalised', () => {
  it('stores the lead, its enquiry message and the agent ref, and calls Bitrix', async () => {
    const { deps, portals, db } = setup();
    const res = await portals.ingestNormalised(normalised(), { raw: 'kept' });
    expect(res.status).toBe(200);
    const lead = getLead(db, res.lead_id!)!;
    expect(lead).toMatchObject({
      source: 'bayut',
      external_id: 'ext-1',
      name: 'Sara Khan',
      phone: '+971501234567',
      email: 'sara@example.test',
      category: 'offplan',
      status: 'new',
      listing_ref: 'Marina Tower 1204',
      portal_agent_ref: 'id=77;email=agent@prima.test',
      opening_sent_at: null,
    });
    const msgs = listMessages(db, lead.id);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({ direction: 'in', author: 'lead', text: 'Is this still available?', wa_message_id: null });
    expect(deps.bitrix.calls).toEqual([{ op: 'ensureLead', args: [lead.id, 'Is this still available?'] }]);
    const raw = db.prepare('SELECT raw_payload FROM leads WHERE id = ?').pluck().get(lead.id);
    expect(raw).toBe('{"raw":"kept"}');
  });

  it('answers 200 and does nothing else for a repeated external_id', async () => {
    const { deps, portals, db } = setup();
    const first = await portals.ingestNormalised(normalised(), {});
    const again = await portals.ingestNormalised(normalised({ message: 'second delivery' }), {});
    expect(again).toEqual({ status: 200, lead_id: null });
    expect(count(db, 'leads')).toBe(1);
    expect(count(db, 'messages')).toBe(1);
    expect(deps.bitrix.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(deps.waSender.sent).toHaveLength(1);
    expect(getLead(db, first.lead_id!)!.opening_sent_at).not.toBeNull();
  });

  it('treats the same external_id on the other portal as a different lead', async () => {
    const { portals, db } = setup();
    await portals.ingestNormalised(normalised(), {});
    const other = await portals.ingestNormalised(normalised({ source: 'propertyfinder' }), {});
    expect(other.lead_id).not.toBeNull();
    expect(count(db, 'leads')).toBe(2);
  });

  it('keeps a lead without a message or agent ref', async () => {
    const { deps, portals, db } = setup();
    const res = await portals.ingestNormalised(normalised({ message: null, portal_agent_ref: null, email: null }), {});
    expect(count(db, 'messages')).toBe(0);
    expect(getLead(db, res.lead_id!)!.portal_agent_ref).toBeNull();
    expect(deps.bitrix.calls[0]).toEqual({ op: 'ensureLead', args: [res.lead_id, undefined] });
  });

  it('puts a lead with an unusable phone or empty id in portal_inbox instead', async () => {
    const { deps, portals, db } = setup();
    expect(await portals.ingestNormalised(normalised({ phone: 'not a phone' }), { a: 1 })).toEqual({ status: 202, lead_id: null });
    expect(await portals.ingestNormalised(normalised({ external_id: '  ' }), { b: 2 })).toEqual({ status: 202, lead_id: null });
    expect(count(db, 'leads')).toBe(0);
    expect(count(db, 'portal_inbox')).toBe(2);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(deps.waSender.sent).toHaveLength(0);
    expect(deps.bitrix.calls).toHaveLength(0);
  });

  it('does not wait for Bitrix before answering', async () => {
    const { deps, portals } = setup({ parsers: { bayut: () => normalised(), propertyfinder: () => null } });
    deps.bitrix.ensureLead = () => new Promise<void>(() => {});
    // Raced against a sentinel so a regression fails on the assertion instead of the test timeout.
    const pending = 'still waiting';
    const settle = <T,>(p: Promise<T>) => Promise.race([p, new Promise<string>((r) => setTimeout(() => r(pending), 5_000))]);
    const direct = settle(portals.ingestNormalised(normalised({ external_id: 'fast-1' }), {}));
    const viaReceive = settle(portals.receive('bayut', { any: 'thing' }));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await direct).toMatchObject({ status: 200 });
    expect(await viaReceive).toMatchObject({ status: 200 });
  });

  it('survives a Bitrix failure', async () => {
    const { deps, portals } = setup();
    deps.bitrix.ensureLead = async () => {
      throw new Error('boom');
    };
    const res = await portals.ingestNormalised(normalised(), {});
    expect(res.status).toBe(200);
    await vi.advanceTimersByTimeAsync(90_000);
    expect(deps.waSender.sent).toHaveLength(1);
  });
});

describe('opening delay', () => {
  it('waits the full 30 s at the low edge of the random draw', async () => {
    const { deps, portals } = setup({ random: () => 0 });
    await portals.ingestNormalised(normalised(), {});
    await vi.advanceTimersByTimeAsync(29_999);
    expect(deps.waSender.sent).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(deps.waSender.sent).toHaveLength(1);
  });

  it('sends by 90 s at the high edge of the random draw, and not before 89 s', async () => {
    const { deps, portals } = setup({ random: () => 0.999999 });
    await portals.ingestNormalised(normalised(), {});
    await vi.advanceTimersByTimeAsync(89_000);
    expect(deps.waSender.sent).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(deps.waSender.sent).toHaveLength(1);
  });

  it('draws within 30–90 s for the default random source', async () => {
    const { deps, portals } = setup({ random: Math.random });
    for (let i = 0; i < 20; i++) await portals.ingestNormalised(normalised({ external_id: `e${i}` }), {});
    await vi.advanceTimersByTimeAsync(29_999);
    expect(deps.waSender.sent).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(60_001);
    expect(deps.waSender.sent).toHaveLength(20);
  });
});

describe('opening message', () => {
  it("fills the category's opening_message and sends it as the AI", async () => {
    const { deps, portals, db } = setup();
    const res = await portals.ingestNormalised(normalised(), {});
    await vi.advanceTimersByTimeAsync(30_000);
    expect(deps.waSender.sent).toEqual([
      { to: '+971501234567', text: 'Hi Sara Khan, thanks for your enquiry about Marina Tower 1204.', lead_id: res.lead_id, author: 'ai' },
    ]);
    expect(getLead(db, res.lead_id!)!.opening_sent_at).not.toBeNull();
  });

  it('never leaves a raw placeholder when name or listing is missing', async () => {
    const { deps, portals } = setup();
    await portals.ingestNormalised(normalised({ name: null, listing_ref: null }), {});
    await vi.advanceTimersByTimeAsync(30_000);
    expect(deps.waSender.sent[0]!.text).toBe('Hi, thanks for your enquiry about.');
  });

  it('sends a neutral opening when the category is unknown', async () => {
    const { deps, portals } = setup();
    await portals.ingestNormalised(normalised({ category: null }), {});
    await vi.advanceTimersByTimeAsync(30_000);
    const text = deps.waSender.sent[0]!.text;
    expect(text).toMatch(/^Hi Sara Khan, /);
    expect(text).toMatch(/off-plan/);
    expect(text).toMatch(/rental/);
    expect(text).not.toMatch(/[{}]/);
  });

  it('sends the neutral opening when the category has no playbook or an empty opening', async () => {
    const { deps, portals } = setup();
    await portals.ingestNormalised(normalised({ category: 'rental' }), {});
    seedPlaybook(deps.db, 'secondary', { opening_message: '   ' });
    await portals.ingestNormalised(normalised({ external_id: 'ext-2', category: 'secondary' }), {});
    await vi.advanceTimersByTimeAsync(30_000);
    expect(deps.waSender.sent).toHaveLength(2);
    for (const s of deps.waSender.sent) expect(s.text).toMatch(/off-plan/);
  });

  it('skips the opening when the lead already moved on', async () => {
    const { deps, portals, db } = setup();
    const res = await portals.ingestNormalised(normalised(), {});
    changeLeadStatus(db, res.lead_id!, 'chatting', 'system');
    await vi.advanceTimersByTimeAsync(90_000);
    expect(deps.waSender.sent).toHaveLength(0);
    expect(getLead(db, res.lead_id!)!.opening_sent_at).toBeNull();
  });

  it('skips the opening when the lead already wrote on WhatsApp', async () => {
    const { deps, portals, db } = setup();
    const res = await portals.ingestNormalised(normalised(), {});
    insertMessage(db, { lead_id: res.lead_id!, direction: 'in', author: 'lead', text: 'hello', wa_message_id: 'WA1' });
    await vi.advanceTimersByTimeAsync(90_000);
    expect(deps.waSender.sent).toHaveLength(0);
    expect(getLead(db, res.lead_id!)!.opening_sent_at).toBeNull();
  });

  it('skips the opening when something was already sent to the lead', async () => {
    const { deps, portals, db } = setup();
    const res = await portals.ingestNormalised(normalised(), {});
    insertMessage(db, { lead_id: res.lead_id!, direction: 'out', author: 'admin', text: 'hi from the desk' });
    await vi.advanceTimersByTimeAsync(90_000);
    expect(deps.waSender.sent).toHaveLength(0);
    expect(getLead(db, res.lead_id!)!.opening_sent_at).toBeNull();
  });

  it('skips the opening while the AI is paused for the lead', async () => {
    const { deps, portals, db } = setup();
    const res = await portals.ingestNormalised(normalised(), {});
    pauseAiForHours(db, res.lead_id!, 12, 'admin');
    await vi.advanceTimersByTimeAsync(90_000);
    expect(deps.waSender.sent).toHaveLength(0);
    expect(getLead(db, res.lead_id!)!.opening_sent_at).toBeNull();
  });

  it('does not retry a number that is not on WhatsApp', async () => {
    const { deps, portals, db } = setup();
    deps.waSender.notOnWhatsApp.add('+971501234567');
    const realSend = deps.waSender.sendToLead;
    let attempts = 0;
    deps.waSender.sendToLead = (...args) => {
      attempts += 1;
      return realSend(...args);
    };
    const res = await portals.ingestNormalised(normalised(), {});
    await vi.advanceTimersByTimeAsync(OPENING_RETRY_MS * (OPENING_MAX_RETRIES + 2));
    expect(attempts).toBe(1);
    expect(deps.waSender.sent).toHaveLength(0);
    expect(getLead(db, res.lead_id!)!.opening_sent_at).toBeNull();
  });

  it('retries later when WhatsApp is not linked, then sends', async () => {
    const { deps, portals, db } = setup();
    deps.waSender.linked = false;
    const res = await portals.ingestNormalised(normalised(), {});
    await vi.advanceTimersByTimeAsync(30_000);
    expect(deps.waSender.sent).toHaveLength(0);
    deps.waSender.linked = true;
    await vi.advanceTimersByTimeAsync(OPENING_RETRY_MS - 1);
    expect(deps.waSender.sent).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(deps.waSender.sent).toHaveLength(1);
    expect(getLead(db, res.lead_id!)!.opening_sent_at).not.toBeNull();
  });

  it('gives up in-process after the retry limit, leaving it to resumePending', async () => {
    const { deps, portals, db } = setup();
    let attempts = 0;
    deps.waSender.sendToLead = async () => {
      attempts += 1;
      return { ok: false, error: 'send_failed' };
    };
    const res = await portals.ingestNormalised(normalised(), {});
    await vi.advanceTimersByTimeAsync(30_000 + OPENING_RETRY_MS * (OPENING_MAX_RETRIES + 3));
    expect(attempts).toBe(1 + OPENING_MAX_RETRIES);
    expect(getLead(db, res.lead_id!)!.opening_sent_at).toBeNull();
  });
});

describe('receive', () => {
  it('stores an unreadable payload in portal_inbox, answers 202 and logs top-level keys only', async () => {
    const cap = captureLogger();
    const { portals, db } = setup({ log: cap.log });
    const payload = { lead: { phone: '0501112222', note: 'PRIVATE-NOTE' }, id: 'abc-123' };
    const res = await portals.receive('propertyfinder', payload);
    expect(res).toEqual({ status: 202, lead_id: null });
    expect(count(db, 'leads')).toBe(0);
    const row = db.prepare('SELECT source, raw_payload FROM portal_inbox').get() as { source: string; raw_payload: string };
    expect(row.source).toBe('propertyfinder');
    expect(JSON.parse(row.raw_payload)).toEqual(payload);
    const logged = cap.text();
    expect(logged).toContain('"keys":["lead","id"]');
    expect(logged).not.toContain('PRIVATE-NOTE');
    expect(logged).not.toContain('0501112222');
    expect(logged).not.toContain('abc-123');
  });

  it('caps the logged keys at 20, each at 40 characters, and reports the total', async () => {
    const cap = captureLogger();
    const { portals } = setup({ log: cap.log });
    const payload: Record<string, number> = {};
    for (let i = 0; i < 5_000; i++) payload[`${'k'.repeat(60)}${i}`] = i;
    expect((await portals.receive('bayut', payload)).status).toBe(202);
    const line = cap.lines().find((l) => l.msg === 'portal payload kept unparsed')!;
    const keys = line.keys as string[];
    expect(keys).toHaveLength(20);
    expect(Math.max(...keys.map((k) => k.length))).toBe(40);
    expect(line.key_count).toBe(5_000);
    expect(cap.text().length).toBeLessThan(2_000);
  });

  it('keeps a non-object body without logging it', async () => {
    const cap = captureLogger();
    const { portals, db } = setup({ log: cap.log });
    expect((await portals.receive('bayut', undefined)).status).toBe(202);
    expect((await portals.receive('bayut', 'SOME-TEXT')).status).toBe(202);
    expect(count(db, 'portal_inbox')).toBe(2);
    expect(cap.text()).not.toContain('SOME-TEXT');
  });

  const lead = (over: Partial<NormalisedPortalLead> = {}) => normalised(over);
  const parsersFor = (fn: PortalParser): Record<PortalSource, PortalParser> => ({ bayut: fn, propertyfinder: fn });

  it('creates the lead when a parser reads the payload', async () => {
    const { portals, db } = setup({ parsers: parsersFor(() => lead()) });
    const res = await portals.receive('bayut', { anything: 1 });
    expect(res.status).toBe(200);
    expect(res.lead_id).not.toBeNull();
    expect(count(db, 'portal_inbox')).toBe(0);
  });

  it('keeps the payload when the parser throws or returns another source', async () => {
    const throwing = setup({
      parsers: parsersFor(() => {
        throw new Error('bad shape');
      }),
    });
    expect((await throwing.portals.receive('bayut', { x: 1 })).status).toBe(202);
    expect(count(throwing.db, 'portal_inbox')).toBe(1);
    tmp?.cleanup();

    const mismatched = setup({ parsers: parsersFor(() => lead({ source: 'propertyfinder' })) });
    expect((await mismatched.portals.receive('bayut', { x: 1 })).status).toBe(202);
    expect(count(mismatched.db, 'leads')).toBe(0);
    expect(count(mismatched.db, 'portal_inbox')).toBe(1);
  });

  it('answers 200 for a repeated delivery through the parser path', async () => {
    const { portals, db } = setup({ parsers: parsersFor(() => lead()) });
    await portals.receive('bayut', { n: 1 });
    expect(await portals.receive('bayut', { n: 1 })).toEqual({ status: 200, lead_id: null });
    expect(count(db, 'leads')).toBe(1);
  });
});

describe('resumePending', () => {
  it('re-schedules openings for portal leads that have none and sends them', async () => {
    const { deps, portals, db } = setup();
    const a = seedLead(db, { source: 'bayut', phone: '+971501110001' });
    const b = seedLead(db, { source: 'propertyfinder', phone: '+971501110002', category: 'offplan', listing_ref: 'Tower X', name: 'Omar' });
    await portals.resumePending();
    expect(deps.waSender.sent).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(deps.waSender.sent.map((s) => s.lead_id).sort()).toEqual([a.id, b.id]);
    expect(deps.waSender.sent.find((s) => s.lead_id === b.id)!.text).toBe('Hi Omar, thanks for your enquiry about Tower X.');
    expect(getLead(db, a.id)!.opening_sent_at).not.toBeNull();
    expect(getLead(db, b.id)!.opening_sent_at).not.toBeNull();
  });

  it('skips opened, whatsapp-source, moved-on and not_on_whatsapp leads', async () => {
    const { deps, portals, db } = setup();
    seedLead(db, { source: 'bayut', phone: '+971501110011', opening_sent_at: '2026-01-01T00:00:00.000Z' });
    seedLead(db, { source: 'whatsapp', phone: '+971501110012' });
    seedLead(db, { source: 'bayut', phone: '+971501110013', status: 'chatting' });
    seedLead(db, { source: 'propertyfinder', phone: '+971501110014', attention_reason: 'not_on_whatsapp: no account' });
    await portals.resumePending();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(deps.waSender.sent).toHaveLength(0);
  });

  it('never opens or syncs a demo lead after a restart', async () => {
    const { deps, portals, db } = setup();
    seedLead(db, { source: 'bayut', phone: '+971501110031', demo: true });
    seedLead(db, { source: 'propertyfinder', phone: '+971501110032', demo: true, bitrix_sync_error: 'timeout' });
    await portals.resumePending();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(deps.waSender.sent).toHaveLength(0);
    expect(deps.bitrix.calls).toEqual([]);
  });

  it('retries Bitrix for portal leads with a sync error only', async () => {
    const { deps, portals, db } = setup();
    const failed = seedLead(db, { source: 'bayut', phone: '+971501110021', bitrix_sync_error: 'timeout', opening_sent_at: '2026-01-01T00:00:00.000Z' });
    seedLead(db, { source: 'bayut', phone: '+971501110022', opening_sent_at: '2026-01-01T00:00:00.000Z' });
    seedLead(db, { source: 'whatsapp', phone: '+971501110023', bitrix_sync_error: 'timeout' });
    await portals.resumePending();
    await vi.advanceTimersByTimeAsync(0);
    expect(deps.bitrix.calls).toEqual([{ op: 'ensureLead', args: [failed.id, undefined] }]);
  });

  it('does not double-send when an opening is already scheduled', async () => {
    const { deps, portals } = setup();
    // A slow send keeps the first attempt in flight while a second timer (same instant) fires.
    const realSend = deps.waSender.sendToLead;
    let attempts = 0;
    deps.waSender.sendToLead = async (...args) => {
      attempts += 1;
      await new Promise((r) => setTimeout(r, 1_000));
      return realSend(...args);
    };
    await portals.ingestNormalised(normalised(), {});
    await portals.resumePending();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(attempts).toBe(1);
    expect(deps.waSender.sent).toHaveLength(1);
  });
});

describe('push notifications', () => {
  it('a new portal lead notifies the admin with the portal, name and enquiry; a repeat does not', async () => {
    const { deps, portals } = setup();
    const res = await portals.ingestNormalised(normalised({ source: 'propertyfinder' }), {});
    await portals.ingestNormalised(normalised({ source: 'propertyfinder' }), {});
    expect(deps.notifier.sent).toEqual([
      {
        to: { role: 'admin' },
        msg: { title: 'New Property Finder lead', body: 'Sara Khan: Is this still available?', url: `/leads/${res.lead_id}`, tag: `lead-${res.lead_id}` },
      },
    ]);
  });
});
