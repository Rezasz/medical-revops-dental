import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ensureSeedPlaybooks } from '../../server/src/ai/index.js';
import { buildApp } from '../../server/src/app.js';
import type { ReportOverview, AgentCardData, ChatResponse } from '../../server/src/contracts.js';
import { formatPortalAgentRef } from '../../server/src/lib/portalRef.js';
import type { NormalisedPortalLead } from '../../server/src/portals/index.js';
import { wireServices } from '../../server/src/services.js';
import { fakeSocketFactory } from '../../server/src/wa/fake-socket.js';
import {
  authCookie,
  buildTestApp,
  fakeBitrix,
  fakeChatModel,
  fakeTools,
  makeDeps,
  seedAgent,
  testEnv,
  type TestApp,
} from '../../server/test/helpers.js';

let t: TestApp | undefined;
let cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  vi.useRealTimers();
  await t?.cleanup();
  t = undefined;
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
});

const LEAD_PHONE = '+971505551212';

/** Our own portal type, not a provider payload: the real parsers wait for captured fixtures. */
function testParser(payload: unknown): NormalisedPortalLead | null {
  const p = payload as { id?: string; name?: string; phone?: string; agent?: string };
  if (!p?.id || !p.phone) return null;
  return {
    source: 'bayut',
    external_id: p.id,
    name: p.name ?? null,
    phone: p.phone,
    email: null,
    message: 'Is the 1BR in JVC still available?',
    listing_ref: 'BY-88213',
    portal_agent_ref: formatPortalAgentRef({ id: p.agent }),
    category: 'offplan',
  };
}

const call = (id: string, name: string, args: unknown) => ({ id, name, arguments: JSON.stringify(args) });

/** The model: save the required fields, qualify, then answer. */
function scriptedModel(_req: unknown, index: number): ChatResponse {
  if (index === 0)
    return {
      content: null,
      tool_calls: [
        call('c1', 'save_fields', {
          fields: { area_or_project: 'JVC', budget_aed: '1.1M', bedrooms: '1', purpose: 'investment', name: 'Omar Khalid' },
        }),
      ],
    };
  if (index === 1) return { content: null, tool_calls: [call('c2', 'mark_qualified', { summary: 'JVC 1BR, AED 1.1M, investment.' })] };
  return { content: 'Thank you Omar, a colleague will message you shortly.', tool_calls: [] };
}

function dubaiToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dubai' }).format(new Date());
}

describe('smoke', () => {
  it('boots the composed app over a real SQLite file', async () => {
    t = await buildTestApp();
    const res = await t.app.inject({ url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(t.db.prepare("SELECT COUNT(*) FROM schema_migrations WHERE name = '001_init.sql'").pluck().get()).toBe(1);
  });

  it('portal lead → opening → chat → qualified → handed to the agent → agent message → Bitrix → reports', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'ld-smoke-'));
    const fake = fakeSocketFactory();
    const bitrix = fakeBitrix();
    const model = fakeChatModel(scriptedModel);
    const { deps, tmp } = makeDeps({ env: testEnv({ DATA_DIR: dataDir }), bitrix, chatModel: model, tools: fakeTools() });
    cleanups.push(() => tmp.cleanup());
    ensureSeedPlaybooks(deps.db);
    wireServices(deps, {
      whatsapp: { socketFactory: fake.factory, typingMs: [0, 0], debounceMs: 50, minChatGapMs: 0 },
      portals: { parsers: { bayut: testParser, propertyfinder: () => null }, random: () => 0 },
      keep: ['chatModel', 'tools', 'bitrix'],
    });
    const app = await buildApp(deps);
    await app.ready();
    cleanups.push(async () => {
      await deps.waSessions.stopAll();
      await app.close();
    });

    const agent = seedAgent(deps.db, { first_name: 'Sara', whatsapp: '+971550102030', bayut_agent_ref: 'BY-AG-7', categories: ['offplan'] });
    const admin = authCookie(app, deps.db, { role: 'admin' });
    const agentCookie = authCookie(app, deps.db, { role: 'agent', agent_id: agent.id });

    // The admin links the business number.
    await deps.waSessions.link('business');
    const business = fake.last('business');
    business.emit({ type: 'open', number: deps.env.WA_BUSINESS_NUMBER });
    expect(deps.waSender.status().status).toBe('linked');

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const until = async (what: string, ok: () => boolean) => {
      for (let i = 0; i < 200 && !ok(); i++) await vi.advanceTimersByTimeAsync(1_000);
      expect(ok(), what).toBe(true);
    };
    const lead = () =>
      deps.db.prepare('SELECT id, status, agent_id, opening_sent_at FROM leads WHERE phone = ?').get(LEAD_PHONE) as
        | { id: number; status: string; agent_id: number | null; opening_sent_at: string | null }
        | undefined;

    // 1. Bayut posts a lead.
    const hook = await app.inject({
      method: 'POST',
      url: '/webhooks/bayut',
      headers: { 'content-type': 'application/json', 'x-webhook-secret': deps.env.BAYUT_WEBHOOK_SECRET },
      payload: { id: 'BY-1001', name: 'Omar Khalid', phone: LEAD_PHONE, agent: 'BY-AG-7' },
    });
    expect(hook.statusCode).toBe(200);
    const leadId = lead()!.id;
    expect(bitrix.calls.map((c) => c.op)).toContain('ensureLead');

    // 2. The opening message goes out after the 30 s delay.
    await until('opening sent', () => business.sent.some((m) => m.phone === LEAD_PHONE));
    expect(business.sent.find((m) => m.phone === LEAD_PHONE)!.text).toContain('Omar');
    expect(lead()!.opening_sent_at).not.toBeNull();

    // 3. The lead answers on WhatsApp; the AI collects the fields and qualifies.
    business.emit({
      type: 'message',
      msg: {
        owner: 'business',
        wa_message_id: 'WA-LEAD-1',
        chat_kind: 'user',
        remote_phone: LEAD_PHONE,
        from_me: false,
        text: 'Yes, budget 1.1M, one bedroom in JVC, for investment.',
        media_kind: null,
        timestamp: new Date().toISOString(),
      },
    });

    // 4. Qualified → matched to Sara by her Bayut agent id → handed over.
    await until('handed over', () => lead()!.status === 'handed_over');
    expect(lead()!.agent_id).toBe(agent.id);
    await until('agent told', () => business.sent.some((m) => m.phone === agent.whatsapp));
    expect(business.sent.find((m) => m.phone === agent.whatsapp)!.text).toContain('Omar');
    const statuses = (deps.db.prepare('SELECT to_status FROM lead_events WHERE lead_id = ? AND to_status IS NOT NULL ORDER BY id').pluck().all(leadId) as string[]);
    expect(statuses).toEqual(expect.arrayContaining(['qualified', 'handed_over']));

    // 5. Bitrix got the lead and the handover.
    expect(bitrix.calls.map((c) => c.op)).toEqual(expect.arrayContaining(['ensureLead', 'onQualified']));

    // 6. Sara writes to the lead from her own linked WhatsApp: stored on the lead, status contacted.
    await deps.waSessions.link(`agent:${agent.id}`);
    const agentPhone = fake.last(`agent:${agent.id}`);
    agentPhone.emit({ type: 'open', number: agent.whatsapp });
    const privateChat = { owner: `agent:${agent.id}` as const, chat_kind: 'user' as const, media_kind: null, timestamp: new Date().toISOString() };
    agentPhone.emit({ type: 'message', msg: { ...privateChat, wa_message_id: 'WA-PRIVATE-1', remote_phone: '+971509999999', from_me: true, text: 'see you tonight' } });
    agentPhone.emit({ type: 'message', msg: { ...privateChat, wa_message_id: 'WA-AGENT-1', remote_phone: LEAD_PHONE, from_me: true, text: 'Hi Omar, Sara from Prima here.' } });
    await until('contacted', () => lead()!.status === 'contacted');
    expect(agentPhone.sendAttempts).toBe(0);
    const stored = deps.db.prepare('SELECT author, agent_id, text FROM messages WHERE agent_id IS NOT NULL').all();
    expect(stored).toEqual([{ author: 'agent', agent_id: agent.id, text: 'Hi Omar, Sara from Prima here.' }]);

    // 7. Reports count it.
    vi.useRealTimers();
    const today = dubaiToday();
    const overview = (await app.inject({ url: `/api/reports/overview?from=${today}&to=${today}`, headers: { cookie: admin } })).json() as ReportOverview;
    expect(overview.leads.value).toBe(1);
    expect(overview.qualified.value).toBe(1);
    expect(overview.by_source.find((s) => s.source === 'bayut')!.count).toBe(1);
    const card = (await app.inject({ url: `/api/reports/me?from=${today}&to=${today}`, headers: { cookie: agentCookie } })).json() as AgentCardData;
    expect(card.assigned).toBe(1);
    expect(card.contacted).toBe(1);

    // 8. The agent sees the lead as theirs.
    const mine = await app.inject({ url: `/api/leads/${leadId}`, headers: { cookie: agentCookie } });
    expect(mine.statusCode).toBe(200);
  });
});
