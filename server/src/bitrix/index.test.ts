import { afterEach, describe, expect, it } from 'vitest';
import { changeLeadStatus, getLead } from '../db/index.js';
import { captureLogger, makeDeps, seedAgent, seedLead, seedPlaybook, testEnv, type TmpDb } from '../../test/helpers.js';
import { createBitrixClient } from './index.js';

// No Bitrix response has been captured yet. These bodies are the minimal {result}/{error}
// envelopes we assume; they pin our request building and retry policy, not Bitrix's behaviour.
// Real captures belong under server/fixtures once the admin has some.

const HOOK = 'https://acme.bitrix24.example/rest/7/s3cr3tw3bhook/';

interface Call {
  method: string;
  params: Record<string, unknown>;
}

type Reply = { status?: number; body: unknown } | Error;

function setup(handler: (c: Call, n: number) => Reply) {
  const calls: Call[] = [];
  const sleeps: number[] = [];
  const impl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    expect(url.startsWith(HOOK)).toBe(true);
    expect(url.endsWith('.json')).toBe(true);
    const c: Call = { method: url.slice(HOOK.length, -'.json'.length), params: JSON.parse(String(init?.body)) as Record<string, unknown> };
    calls.push(c);
    const r = handler(c, calls.length - 1);
    if (r instanceof Error) throw r;
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
  }) as typeof fetch;
  const cap = captureLogger();
  const made = makeDeps({ env: testEnv({ BITRIX_WEBHOOK_URL: HOOK }), log: cap.log });
  tmp = made.tmp;
  const client = createBitrixClient(made.deps, { fetch: impl, sleep: async (ms) => void sleeps.push(ms) });
  return { client, calls, sleeps, deps: made.deps, db: made.deps.db, cap };
}

let tmp: TmpDb | undefined;
afterEach(() => tmp?.cleanup());

const none = { body: { result: [] } };

describe('ensureLead', () => {
  it('looks for a duplicate by phone, then creates the lead and saves its id', async () => {
    const t = setup((c) => (c.method === 'crm.duplicate.findbycomm' ? none : { body: { result: 4711 } }));
    const lead = seedLead(t.db, { source: 'bayut', name: 'Sara Ali', phone: '+971501112233', email: 'sara@example.test' });
    await t.client.ensureLead(lead.id, 'Is the Marina flat still available?');

    expect(t.calls.map((c) => c.method)).toEqual(['crm.duplicate.findbycomm', 'crm.lead.add']);
    expect(t.calls[0]?.params).toEqual({ type: 'PHONE', values: ['+971501112233'], entity_type: 'LEAD' });
    expect(t.calls[1]?.params).toEqual({
      fields: {
        TITLE: 'bayut - Sara Ali',
        NAME: 'Sara Ali',
        PHONE: [{ VALUE: '+971501112233', VALUE_TYPE: 'WORK' }],
        EMAIL: [{ VALUE: 'sara@example.test', VALUE_TYPE: 'WORK' }],
        SOURCE_ID: 'BAYUT',
        COMMENTS: 'Is the Marina flat still available?',
      },
    });
    const saved = getLead(t.db, lead.id)!;
    expect(saved.bitrix_lead_id).toBe('4711');
    expect(saved.bitrix_sync_error).toBeNull();
  });

  it('a duplicate found means no crm.lead.add', async () => {
    const t = setup(() => ({ body: { result: { LEAD: [902], CONTACT: [] } } }));
    const lead = seedLead(t.db);
    await t.client.ensureLead(lead.id, 'hi');
    expect(t.calls.map((c) => c.method)).toEqual(['crm.duplicate.findbycomm']);
    expect(getLead(t.db, lead.id)?.bitrix_lead_id).toBe('902');
  });

  it('never calls Bitrix for a demo lead, created or qualified', async () => {
    const { client, calls, db } = setup(() => none);
    const lead = seedLead(db, { source: 'bayut', demo: true, status: 'qualified' });
    await client.ensureLead(lead.id, 'hi');
    await client.onQualified(lead.id);
    await client.addComment(lead.id, 'x');
    // Even one that somehow carries a Bitrix id.
    const linked = seedLead(db, { source: 'bayut', demo: true, status: 'handed_over', bitrix_lead_id: '77', bitrix_sync_error: 'x' });
    await client.ensureLead(linked.id);
    await client.onQualified(linked.id);
    await client.addComment(linked.id, 'x');
    expect(calls).toEqual([]);
    expect(getLead(db, lead.id)).toMatchObject({ bitrix_lead_id: null, bitrix_sync_error: null });
  });

  it('does nothing for a lead that already has a Bitrix id and no error', async () => {
    const t = setup(() => none);
    const lead = seedLead(t.db, { bitrix_lead_id: '5' });
    await t.client.ensureLead(lead.id);
    expect(t.calls).toEqual([]);
  });

  it('retries 3 times with backoff, then sets bitrix_sync_error and never throws', async () => {
    const t = setup(() => ({ status: 500, body: { error: 'INTERNAL_SERVER_ERROR', error_description: 'down' } }));
    const lead = seedLead(t.db);
    await expect(t.client.ensureLead(lead.id, 'x')).resolves.toBeUndefined();

    expect(t.calls).toHaveLength(4); // first attempt + 3 retries; each stops at the duplicate lookup
    expect(t.sleeps).toEqual([1000, 2000, 4000]);
    const saved = getLead(t.db, lead.id)!;
    expect(saved.bitrix_lead_id).toBeNull();
    expect(saved.bitrix_sync_error).toContain('INTERNAL_SERVER_ERROR');
  });

  it('succeeds on a later attempt and clears an old sync error', async () => {
    const t = setup((c, n) => (n < 2 ? new Error('socket hang up') : c.method === 'crm.duplicate.findbycomm' ? none : { body: { result: 12 } }));
    const lead = seedLead(t.db, { bitrix_sync_error: 'old failure' });
    await t.client.ensureLead(lead.id);
    const saved = getLead(t.db, lead.id)!;
    expect(saved.bitrix_lead_id).toBe('12');
    expect(saved.bitrix_sync_error).toBeNull();
    expect(t.sleeps).toEqual([1000, 2000]);
  });

  it('the stored error, the log and test() never contain the webhook URL or its secret', async () => {
    const t = setup(() => new Error(`connect ECONNREFUSED ${HOOK}crm.lead.add.json s3cr3tw3bhook`));
    const lead = seedLead(t.db);
    await t.client.ensureLead(lead.id);
    const saved = getLead(t.db, lead.id)!;
    expect(saved.bitrix_sync_error).toContain('[webhook]');
    expect(saved.bitrix_sync_error).not.toContain('s3cr3tw3bhook');
    expect(saved.bitrix_sync_error).not.toContain('bitrix24.example/rest');
    expect(t.cap.text()).not.toContain('s3cr3tw3bhook');
    const test = await t.client.test();
    expect(JSON.stringify(test)).not.toContain('s3cr3tw3bhook');
  });

  it('two concurrent calls for one lead create one Bitrix lead', async () => {
    const t = setup((c) => (c.method === 'crm.duplicate.findbycomm' ? none : { body: { result: 77 } }));
    const lead = seedLead(t.db);
    await Promise.all([t.client.ensureLead(lead.id, 'a'), t.client.ensureLead(lead.id, 'b')]);
    expect(t.calls.filter((c) => c.method === 'crm.lead.add')).toHaveLength(1);
  });
});

describe('onQualified', () => {
  it('updates status and assignee, then adds a timeline comment with summary and labelled fields', async () => {
    const t = setup(() => ({ body: { result: true } }));
    seedPlaybook(t.db, 'offplan');
    const agent = seedAgent(t.db, { bitrix_user_id: '55' });
    const lead = seedLead(t.db, {
      category: 'offplan',
      bitrix_lead_id: '900',
      summary: 'Wants a 2BR in Marina.',
      collected: { area: 'Marina', budget: '2M', custom: 'x' },
    });
    changeLeadStatus(t.db, lead.id, 'handed_over', 'system', agent.id);

    await t.client.onQualified(lead.id);

    expect(t.calls.map((c) => c.method)).toEqual(['crm.lead.update', 'crm.timeline.comment.add']);
    expect(t.calls[0]?.params).toEqual({ id: '900', fields: { STATUS_ID: 'QUALIFIED', ASSIGNED_BY_ID: '55' } });
    const comment = t.calls[1]!.params as { fields: { ENTITY_ID: string; ENTITY_TYPE: string; COMMENT: string } };
    expect(comment.fields.ENTITY_ID).toBe('900');
    expect(comment.fields.ENTITY_TYPE).toBe('lead');
    expect(comment.fields.COMMENT).toContain('Wants a 2BR in Marina.');
    expect(comment.fields.COMMENT).toContain('- Area: Marina');
    expect(comment.fields.COMMENT).toContain('- Budget (AED): 2M');
    expect(comment.fields.COMMENT).toContain('- custom: x');
  });

  it('omits ASSIGNED_BY_ID when the agent has no bitrix_user_id', async () => {
    const t = setup(() => ({ body: { result: true } }));
    const agent = seedAgent(t.db, { bitrix_user_id: null });
    const lead = seedLead(t.db, { bitrix_lead_id: '900', agent_id: agent.id });
    await t.client.onQualified(lead.id);
    expect((t.calls[0]?.params as { fields: object }).fields).toEqual({ STATUS_ID: 'QUALIFIED' });
  });

  it('creates the Bitrix lead first when it does not exist yet', async () => {
    const t = setup((c) => (c.method === 'crm.duplicate.findbycomm' ? none : { body: { result: c.method === 'crm.lead.add' ? 31 : true } }));
    const lead = seedLead(t.db);
    await t.client.onQualified(lead.id);
    expect(t.calls.map((c) => c.method)).toEqual(['crm.duplicate.findbycomm', 'crm.lead.add', 'crm.lead.update', 'crm.timeline.comment.add']);
    expect((t.calls[2]?.params as { id: string }).id).toBe('31');
  });

  it('retries 3 times then sets bitrix_sync_error; Retry on a handed-over lead re-sends the update', async () => {
    let down = true;
    const t = setup(() => (down ? { status: 503, body: { error: 'QUERY_LIMIT_EXCEEDED' } } : { body: { result: true } }));
    const agent = seedAgent(t.db);
    const lead = seedLead(t.db, { bitrix_lead_id: '900' });
    changeLeadStatus(t.db, lead.id, 'handed_over', 'system', agent.id);
    await t.client.onQualified(lead.id);
    expect(t.calls).toHaveLength(4);
    expect(getLead(t.db, lead.id)?.bitrix_sync_error).toContain('QUERY_LIMIT_EXCEEDED');

    down = false;
    t.calls.length = 0;
    await t.client.ensureLead(lead.id);
    expect(t.calls.map((c) => c.method)).toEqual(['crm.lead.update', 'crm.timeline.comment.add']);
    expect(getLead(t.db, lead.id)?.bitrix_sync_error).toBeNull();
  });
});

describe('addComment and test', () => {
  it('addComment posts to the lead timeline, is a no-op without a Bitrix id and never throws', async () => {
    const t = setup((_c, n) => (n === 1 ? new Error('boom') : { body: { result: 1 } }));
    const withId = seedLead(t.db, { bitrix_lead_id: '8' });
    const without = seedLead(t.db);
    await t.client.addComment(without.id, 'ignored');
    expect(t.calls).toEqual([]);
    await t.client.addComment(withId.id, 'Agent called the lead');
    expect(t.calls[0]).toEqual({ method: 'crm.timeline.comment.add', params: { fields: { ENTITY_ID: '8', ENTITY_TYPE: 'lead', COMMENT: 'Agent called the lead' } } });
    await expect(t.client.addComment(withId.id, 'second')).resolves.toBeUndefined();
  });

  it('test reports ok, and Bitrix errors as text', async () => {
    const ok = setup(() => ({ body: { result: { ID: {} } } }));
    expect(await ok.client.test()).toEqual({ ok: true });
    tmp?.cleanup();
    const bad = setup(() => ({ status: 401, body: { error: 'INVALID_CREDENTIALS', error_description: 'Invalid request credentials' } }));
    const res = await bad.client.test();
    expect(res).toEqual({ ok: false, error: 'Bitrix crm.lead.fields: INVALID_CREDENTIALS - Invalid request credentials' });
  });

  it('call() throws on Bitrix errors and non-JSON responses', async () => {
    const t = setup((_c, n) => (n === 0 ? { body: { error: 'ACCESS_DENIED' } } : { status: 502, body: 'x' }));
    await expect(t.client.call('crm.lead.get', {})).rejects.toThrow(/ACCESS_DENIED/);
    await expect(t.client.call('crm.lead.get', {})).rejects.toThrow(/unexpected response|HTTP 502/);
  });
});
