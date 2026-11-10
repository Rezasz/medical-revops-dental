import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ensureSeedPlaybooks } from '../../server/src/ai/index.js';
import { buildApp } from '../../server/src/app.js';
import { PRACTICE_TIME_ZONE, type ChatRequest, type ChatResponse, type ReportOverview } from '../../server/src/contracts.js';
import { setSetting } from '../../server/src/db/index.js';
import { wireServices } from '../../server/src/services.js';
import { fakeSocketFactory } from '../../server/src/wa/fake-socket.js';
import {
  authCookie,
  buildTestApp,
  fakeChatModel,
  fakeNotifier,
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

const call = (id: string, name: string, args: unknown) => ({ id, name, arguments: JSON.stringify(args) });

/**
 * The model, in the order the engine asks: the new-number classifier, then the qualification turn
 * (category and fields, then mark_qualified), then the closing reply. Tells the classifier from the
 * turn by the tools the request offers, so an extra call would fail the test instead of shifting it.
 */
function scriptedModel(req: ChatRequest, index: number): ChatResponse {
  if (index === 0) {
    expect(req.tools ?? []).toEqual([]);
    return { content: 'yes', tool_calls: [] };
  }
  if (index === 1)
    return {
      content: null,
      tool_calls: [
        call('c1', 'set_category', { category: 'offplan' }),
        call('c2', 'save_fields', {
          fields: { area_or_project: 'JVC', budget_aed: '1.1M', bedrooms: '1', purpose: 'investment', name: 'Omar Khalid' },
        }),
      ],
    };
  if (index === 2) return { content: null, tool_calls: [call('c3', 'mark_qualified', { summary: 'JVC 1BR, AED 1.1M, investment.' })] };
  return { content: 'Thank you Omar, a colleague will message you shortly.', tool_calls: [] };
}

function practiceToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: PRACTICE_TIME_ZONE }).format(new Date());
}

describe('smoke', () => {
  it('boots the composed app over a real SQLite file', async () => {
    t = await buildTestApp();
    const res = await t.app.inject({ url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(t.db.prepare("SELECT COUNT(*) FROM schema_migrations WHERE name = '001_init.sql'").pluck().get()).toBe(1);
  });

  it('a WhatsApp enquiry is qualified and handed to an agent', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'ld-smoke-'));
    const fake = fakeSocketFactory();
    const model = fakeChatModel(scriptedModel);
    const { deps, tmp } = makeDeps({ env: testEnv({ DATA_DIR: dataDir }), chatModel: model, tools: fakeTools() });
    cleanups.push(() => tmp.cleanup());
    ensureSeedPlaybooks(deps.db);
    wireServices(deps, {
      whatsapp: { socketFactory: fake.factory, typingMs: [0, 0], debounceMs: 50, minChatGapMs: 0 },
      keep: ['chatModel', 'tools'],
    });
    // The push recorder instead of the real notifier; services read it from deps at call time.
    const push = fakeNotifier();
    deps.notifier = push;
    const app = await buildApp(deps);
    await app.ready();
    cleanups.push(async () => {
      await deps.waSessions.stopAll();
      await app.close();
    });

    // Auto-assign on, one active agent for the lead's type.
    setSetting(deps.db, 'auto_assign_round_robin', true);
    const agent = seedAgent(deps.db, { first_name: 'Sara', whatsapp: '+971550102030', categories: ['offplan'] });
    const admin = authCookie(app, deps.db, { role: 'admin' });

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
      deps.db.prepare('SELECT id, source, status, category, agent_id FROM leads WHERE phone = ?').get(LEAD_PHONE) as
        | { id: number; source: string; status: string; category: string | null; agent_id: number | null }
        | undefined;

    // 1. A new number writes to the business WhatsApp.
    business.emit({
      type: 'message',
      msg: {
        owner: 'business',
        wa_message_id: 'WA-LEAD-1',
        chat_kind: 'user',
        remote_phone: LEAD_PHONE,
        from_me: false,
        text: 'Hi, I am looking for a one bedroom in JVC for investment, budget 1.1M.',
        media_kind: null,
        timestamp: new Date().toISOString(),
      },
    });

    // 2. The AI collects the required fields and qualifies; the handover assigns round-robin.
    await until('handed over', () => lead()?.status === 'handed_over');
    const handed = lead()!;
    expect(handed).toMatchObject({ source: 'whatsapp', category: 'offplan', agent_id: agent.id });
    expect(model.requests).toHaveLength(4);

    // 3. The agent is notified (push) and sent the handover message; the lead is told who will write.
    expect(push.sent).toContainEqual({
      to: { role: 'agent', agent_id: agent.id },
      msg: expect.objectContaining({ title: 'New lead for you', url: `/my-leads/${handed.id}` }),
    });
    await until('agent told', () => business.sent.some((m) => m.phone === agent.whatsapp));
    expect(business.sent.find((m) => m.phone === agent.whatsapp)!.text).toContain('JVC 1BR, AED 1.1M, investment.');
    expect(business.sent.some((m) => m.phone === LEAD_PHONE && m.text.includes('Sara'))).toBe(true);
    const statuses = deps.db.prepare('SELECT to_status FROM lead_events WHERE lead_id = ? AND to_status IS NOT NULL ORDER BY id').pluck().all(handed.id) as string[];
    expect(statuses).toEqual(expect.arrayContaining(['qualified', 'handed_over']));

    // 4. Reports count one qualified lead.
    vi.useRealTimers();
    const today = practiceToday();
    const overview = (await app.inject({ url: `/api/reports/overview?from=${today}&to=${today}`, headers: { cookie: admin } })).json() as ReportOverview;
    expect(overview.leads.value).toBe(1);
    expect(overview.qualified.value).toBe(1);
  });
});
