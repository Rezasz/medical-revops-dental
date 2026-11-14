import { afterEach, describe, expect, it } from 'vitest';
import { captureLogger, fakeChatModel, makeDeps, seedAgent, testAudience, testEnv, TEST_SETTINGS_KEY, type CapturedLog, type FakeChatModel, type TestDeps } from '../../../test/helpers.js';
import { seedChannelsFromEnv } from '../../channels/seed.js';
import { seedConnectorsFromEnv } from '../../connectors/seed.js';
import type { ChatRequest, ChatResponse, ConversationRow, CrmPatientRow, SessionUser } from '../../contracts.js';
import { recordInbound, updateConversation } from '../../conversations/core.js';
import { createTeam } from '../../conversations/teams.js';
import { runFullSync } from '../../crm/sync.js';
import type { Db } from '../../db/core.js';
import { outreachPaused, setOutreachPaused } from '../../gate/gate.js';
import { parseSettingsKey } from '../../integrations/crypto.js';
import type { Appointment, WaitlistEntry } from '../../integrations/contracts/pms.js';
import { setClockForTests } from '../../lib/clock.js';
import { dentrixModule } from '../../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../../mocks/harness.js';
import { listMockMessages, messagingModule } from '../../mocks/messaging/module.js';
import { createScheduler } from '../../workflows/scheduler.js';
import { ask } from '../answer.js';
import { ASK_TOOLS } from '../tools.js';
import { PROPOSAL_TOOLS } from './tools.js';

// The proposal tools in the ⌘K loop (FD-60): each person's model is offered only the tools they may use, a call to any
// other is refused `not_allowed`, a propose tool stores one pending proposal and sends nothing, and an ask makes at most
// three. A scripted model chooses tools by what it is offered and what it has seen, never by call index. FD-7's harness
// with the Dentrix and messaging modules; the clock is frozen first on Tuesday 2026-11-10, 10:00 in Phoenix.

const TODAY = '2026-11-10';
const T0 = Date.parse('2026-11-10T17:00:00.000Z');
const KEY = parseSettingsKey(TEST_SETTINGS_KEY);
let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
  setClockForTests(null);
});

interface Rig {
  mocks: RunningMocks;
  deps: TestDeps;
  db: Db;
  log: CapturedLog;
  staff: SessionUser;
  admin: SessionUser;
  owner: SessionUser;
}

async function rig(o: { noKey?: boolean } = {}): Promise<Rig> {
  setClockForTests(() => T0);
  const mocks = await startMocks({ modules: [dentrixModule, messagingModule] });
  cleanups.push(() => mocks.close());
  const secret = (n: string): string => mocks.ctx.secret(n);
  const env = testEnv({
    SEED_CONNECTORS: 'mocks',
    MOCKS_URL: mocks.url,
    MOCK_DENTRIX_TOKEN: mocks.token('dentrix'),
    MOCK_SMS_API_KEY: secret('MOCK_SMS_API_KEY'),
    MOCK_SMS_WEBHOOK_SECRET: secret('MOCK_SMS_WEBHOOK_SECRET'),
    MOCK_EMAIL_API_KEY: secret('MOCK_EMAIL_API_KEY'),
    MOCK_EMAIL_WEBHOOK_SECRET: secret('MOCK_EMAIL_WEBHOOK_SECRET'),
  });
  const log = captureLogger();
  const { deps, tmp } = makeDeps({ env, log: log.log });
  // No model key in the store (FD-83).
  if (o.noKey) deps.chatModel.keyed = false;
  const real = deps.connectors;
  cleanups.push(async () => {
    await real.close();
    tmp.cleanup();
  });
  seedConnectorsFromEnv(tmp.db, env, KEY);
  seedChannelsFromEnv(tmp.db, env, KEY);
  deps.channels.reload();
  setOutreachPaused(tmp.db, false);
  expect((await runFullSync(deps)).ok).toBe(true);
  for (const [key, name] of [['front_office', 'Front Office'], ['billing', 'Billing'], ['clinical', 'Clinical']] as const) createTeam(tmp.db, { key, name });
  deps.scheduler = createScheduler(deps, { audiences: [testAudience()] });
  for (const w of mocks.store.list<WaitlistEntry>('waitlist')) mocks.store.remove('waitlist', w.id);
  const s = seedAgent(tmp.db, { first_name: 'Tamsin', last_name: 'Orrell', role: 'staff' });
  const a = seedAgent(tmp.db, { first_name: 'Brio', last_name: 'Halvard', role: 'admin' });
  return { mocks, deps, db: tmp.db, log, staff: { kind: 'staff', staff_id: s.id, role: 'staff' }, admin: { kind: 'staff', staff_id: a.id, role: 'admin' }, owner: { kind: 'owner' } };
}

const signal = (): AbortSignal => new AbortController().signal;
const call = (name: string, args: Record<string, unknown>, id = `call_${name}`): ChatResponse => ({ content: null, tool_calls: [{ id, name, arguments: JSON.stringify(args) }] });
const offered = (req: ChatRequest): string[] => (req.tools ?? []).map((t) => t.name);
const toolResults = (req: ChatRequest): { tool_call_id: string; content: string }[] =>
  req.messages.filter((m): m is Extract<typeof m, { role: 'tool' }> => m.role === 'tool').map((m) => ({ tool_call_id: m.tool_call_id, content: m.content }));
const resultOf = (req: ChatRequest, id: string): Record<string, unknown> | null => {
  const m = toolResults(req).find((t) => t.tool_call_id === id);
  return m ? (JSON.parse(m.content) as Record<string, unknown>) : null;
};
const say = (r: Rig, user: SessionUser, question: string, model: FakeChatModel) => {
  r.deps.chatModel = model;
  return ask(r.deps, user, { question }, signal());
};
const rows = (r: Rig): { state: string; kind: string }[] => r.db.prepare('SELECT state, kind FROM assistant_proposals ORDER BY id').all() as { state: string; kind: string }[];
const allSms = (r: Rig): number => listMockMessages(r.mocks.ctx, { channel: 'sms' }).length;

function freePatients(r: Rig, n: number): CrmPatientRow[] {
  const found = r.db
    .prepare(
      `SELECT * FROM crm_patients p WHERE status = 'active' AND preferred_language = 'en' AND phone IS NOT NULL
         AND phone IN (SELECT phone FROM crm_patients WHERE phone IS NOT NULL GROUP BY phone HAVING COUNT(*) = 1)
         AND NOT EXISTS (SELECT 1 FROM crm_appointments a WHERE a.patient_id = p.id AND a.date >= ? AND a.status != 'cancelled')
       ORDER BY id LIMIT ?`,
    )
    .all(TODAY, n) as CrmPatientRow[];
  if (found.length < n) throw new Error('not enough patients in the dataset');
  return found;
}

function threadOf(r: Rig, p: Pick<CrmPatientRow, 'id' | 'phone'>): ConversationRow {
  const c = recordInbound(r.db, { channel: 'sms', address: p.phone as string, body: 'Can I come in for a cleaning?', provider_message_id: `t-${p.id}` }).conversation;
  return updateConversation(r.db, c.id, { patient_id: p.id, identity: 'verified' }, { kind: 'system' });
}

function onList(r: Rig, p: CrmPatientRow, n: number): void {
  const e: WaitlistEntry = {
    id: `wl_x${n}`,
    patient_id: p.id,
    appointment_type: 'prophy',
    provider_id: null,
    preferred_days: [],
    preferred_from: null,
    preferred_to: null,
    emergency: false,
    created_at: new Date(Date.parse('2026-09-01T16:00:00.000Z') + n * 60_000).toISOString(),
    note: null,
  };
  r.mocks.store.put('waitlist', e.id, e);
}

const READS = ['today_summary', 'who_is_waiting', 'huddle', 'find_patients', 'patient_brief', 'conversation_brief', 'workflow_status', 'search'];

describe('the proposal tools in the loop', () => {
  it('staff are offered the three propose tools and find_times; admins also the two admin tools; the owner only those two', async () => {
    const r = await rig();
    expect(PROPOSAL_TOOLS.map((t) => t.name)).toEqual(['propose_text_waitlist', 'propose_message', 'propose_action', 'propose_workflow_on', 'propose_pause_outreach', 'find_times']);
    // One list, spread into FD-59's.
    expect(ASK_TOOLS.slice(-PROPOSAL_TOOLS.length)).toEqual(PROPOSAL_TOOLS);
    const heard = async (user: SessionUser): Promise<string[]> => {
      const model = fakeChatModel(() => ({ content: 'Nothing to add.', tool_calls: [] }));
      await say(r, user, 'what should I do next', model);
      return offered(model.requests[0] as ChatRequest);
    };
    const staffTools = ['propose_text_waitlist', 'propose_message', 'propose_action', 'find_times'];
    expect(await heard(r.staff)).toEqual([...READS, ...staffTools]);
    expect(await heard(r.admin)).toEqual([...READS, 'propose_text_waitlist', 'propose_message', 'propose_action', 'propose_workflow_on', 'propose_pause_outreach', 'find_times']);
    expect(await heard(r.owner)).toEqual([...READS, 'propose_workflow_on', 'propose_pause_outreach']);
    // Each says it only proposes.
    for (const t of PROPOSAL_TOOLS.filter((x) => x.name.startsWith('propose_'))) expect(t.description, t.name).toMatch(/nothing (?:is sent|changes|runs) until/i);
  });

  it('a forged call to a tool not offered gets not_allowed and runs nothing', async () => {
    const r = await rig();
    const forging = (name: string, args: Record<string, unknown>) =>
      fakeChatModel((req) => (resultOf(req, 'forged') === null && offered(req).length > 0 ? call(name, args, 'forged') : { content: 'Done.', tool_calls: [] }));
    const staffPause = forging('propose_pause_outreach', {});
    await say(r, r.staff, 'pause everything', staffPause);
    expect(resultOf(staffPause.requests.at(-1) as ChatRequest, 'forged')).toEqual({ error: 'not_allowed' });
    const staffOn = forging('propose_workflow_on', { key: 'recall' });
    await say(r, r.staff, 'switch on recall', staffOn);
    expect(resultOf(staffOn.requests.at(-1) as ChatRequest, 'forged')).toEqual({ error: 'not_allowed' });
    const [p] = freePatients(r, 1) as [CrmPatientRow];
    const thread = threadOf(r, p);
    const ownerMessage = forging('propose_message', { conversation_id: thread.id, body: 'Hello.' });
    await say(r, r.owner, 'message them', ownerMessage);
    expect(resultOf(ownerMessage.requests.at(-1) as ChatRequest, 'forged')).toEqual({ error: 'not_allowed' });
    expect(rows(r)).toEqual([]);
    expect(outreachPaused(r.db)).toBe(false);
    expect(allSms(r)).toBe(0);
  });

  it('a propose call stores one pending proposal: the model sees its id, kind and count, the answer carries it with its token, and nothing is sent', async () => {
    const r = await rig();
    const [p] = freePatients(r, 1) as [CrmPatientRow];
    const thread = threadOf(r, p);
    const BODY = 'Yes, we have time on Thursday. Shall I book it?';
    const model = fakeChatModel((req) => {
      if (resultOf(req, 'c1') === null) return call('conversation_brief', { conversation_id: thread.id }, 'c1');
      if (resultOf(req, 'p1') === null && offered(req).includes('propose_message')) return call('propose_message', { conversation_id: thread.id, body: BODY }, 'p1');
      return { content: 'I prepared a reply for your OK.', tool_calls: [] };
    });
    const answer = await say(r, r.staff, 'reply to the cleaning question', model);
    const seen = resultOf(model.requests.at(-1) as ChatRequest, 'p1');
    expect(seen).toMatchObject({ proposal: { kind: 'message', state: 'pending', recipients: 1 } });
    expect(Object.keys((seen as { proposal: object }).proposal).sort()).toEqual(['id', 'kind', 'recipients', 'state']);
    expect(JSON.stringify(seen)).not.toContain(p.first_name);
    expect(answer.proposals).toEqual([expect.objectContaining({ kind: 'message', state: 'pending', token: expect.stringMatching(/^p1\./) as unknown, preview: expect.objectContaining({ message: BODY }) as unknown })]);
    expect(answer.tools).toEqual(['Read a conversation', 'Prepare a message']);
    expect(rows(r)).toEqual([{ state: 'pending', kind: 'message' }]);
    expect(allSms(r)).toBe(0);
  });

  it('a message to a conversation this ask did not cite is refused, and the answer carries no proposal', async () => {
    const r = await rig();
    const [p] = freePatients(r, 1) as [CrmPatientRow];
    const thread = threadOf(r, p);
    const model = fakeChatModel((req) =>
      resultOf(req, 'p1') === null && offered(req).length > 0 ? call('propose_message', { conversation_id: thread.id, body: 'Hello there.' }, 'p1') : { content: 'I could not.', tool_calls: [] },
    );
    const answer = await say(r, r.staff, 'message them', model);
    expect(resultOf(model.requests.at(-1) as ChatRequest, 'p1')).toEqual({ refused: 'not_cited' });
    expect(answer.proposals).toEqual([]);
    expect(rows(r)).toEqual([]);
  });

  it('an ask makes at most three proposals', async () => {
    const r = await rig();
    const model = fakeChatModel((req) =>
      toolResults(req).length === 0 && offered(req).length > 0
        ? { content: null, tool_calls: [1, 2, 3, 4].map((i) => ({ id: `p${i}`, name: 'propose_pause_outreach', arguments: '{}' })) }
        : { content: 'Prepared.', tool_calls: [] },
    );
    const answer = await say(r, r.admin, 'pause outreach', model);
    const last = model.requests.at(-1) as ChatRequest;
    expect([1, 2, 3].map((i) => resultOf(last, `p${i}`))).toEqual([1, 2, 3].map(() => expect.objectContaining({ proposal: expect.objectContaining({ state: 'pending' }) as unknown })));
    expect(resultOf(last, 'p4')).toEqual({ error: 'proposal_limit' });
    expect(answer.proposals).toHaveLength(3);
    expect(rows(r)).toHaveLength(3);
    expect(outreachPaused(r.db)).toBe(false);
  });

  it('find_times gives slot ids on a cited conversation, and propose_action books nothing until approved', async () => {
    const r = await rig();
    const [p] = freePatients(r, 1) as [CrmPatientRow];
    const thread = threadOf(r, p);
    const before = JSON.stringify(r.mocks.store.list<Appointment>('appointment'));
    let slot: string | null = null;
    const model = fakeChatModel((req) => {
      if (resultOf(req, 'c1') === null) return call('conversation_brief', { conversation_id: thread.id }, 'c1');
      const times = resultOf(req, 'f1');
      if (times === null) return call('find_times', { conversation_id: thread.id, type: 'prophy' }, 'f1');
      slot = ((times.options as { slot_id: string }[] | undefined) ?? [])[0]?.slot_id ?? null;
      if (resultOf(req, 'a1') === null && slot !== null) return call('propose_action', { conversation_id: thread.id, name: 'book_slot', input: { slot_id: slot } }, 'a1');
      return { content: 'Prepared a booking for your OK.', tool_calls: [] };
    });
    const answer = await say(r, r.staff, 'book them a cleaning', model);
    expect(resultOf(model.requests.at(-1) as ChatRequest, 'f1')).toHaveProperty('options');
    const times = resultOf(model.requests.at(-1) as ChatRequest, 'f1') as { options: { slot_id: string; label: string }[] };
    expect(times.options.length).toBeGreaterThan(0);
    expect(times.options[0]).toEqual({ slot_id: expect.any(String) as unknown, label: expect.any(String) as unknown });
    expect(slot).not.toBeNull();
    expect(answer.proposals).toEqual([expect.objectContaining({ kind: 'action', state: 'pending', preview: expect.objectContaining({ confirm_label: 'Book' }) as unknown })]);
    expect(JSON.stringify(r.mocks.store.list<Appointment>('appointment'))).toBe(before);
    // find_times on a conversation the ask did not cite is refused.
    const blind = fakeChatModel((req) => (resultOf(req, 'f2') === null && offered(req).length > 0 ? call('find_times', { conversation_id: thread.id, type: 'prophy' }, 'f2') : { content: 'No.', tool_calls: [] }));
    await say(r, r.staff, 'find times', blind);
    expect(resultOf(blind.requests.at(-1) as ChatRequest, 'f2')).toEqual({ refused: 'not_cited' });
  });

  it('"Text the waitlist" with no key makes the pending proposal and sends nothing; a refusal is said in words', async () => {
    const r = await rig({ noKey: true });
    // say() puts this model in deps: it is the one with no key in the store (FD-83).
    const model = fakeChatModel();
    model.keyed = false;
    const [a, b] = freePatients(r, 2) as [CrmPatientRow, CrmPatientRow];
    // No one listed: the refusal is the answer.
    const none = await say(r, r.staff, 'Text the waitlist', model);
    expect(none).toMatchObject({ model: 'no_key', proposals: [], segments: [{ text: "No one on the waitlist matches today's open time." }] });
    onList(r, a, 1);
    onList(r, b, 2);
    const made = await say(r, r.staff, 'Text the waitlist', model);
    expect(made).toMatchObject({ model: 'no_key', segments: [], tools: ['Prepare waitlist texts'] });
    expect(made.proposals).toEqual([expect.objectContaining({ kind: 'text_waitlist', state: 'pending', preview: expect.objectContaining({ recipients: 2, confirm_label: 'Send texts' }) as unknown })]);
    // The owner sends nothing to patients: told so in words.
    const owner = await say(r, r.owner, 'Text the waitlist', model);
    expect(owner).toMatchObject({ model: 'no_key', proposals: [], segments: [{ text: "Texting patients needs a staff member's sign-in." }] });
    expect(model.requests).toHaveLength(0);
    expect(rows(r)).toEqual([{ state: 'pending', kind: 'text_waitlist' }]);
    expect(allSms(r)).toBe(0);
  });
});
