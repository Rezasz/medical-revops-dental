import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { makeDeps, testEnv } from '../../../test/helpers.js';
import { seedConnectorsFromEnv } from '../../connectors/seed.js';
import { ADS_TOOLS, AdLeadEvent, type AdCampaign } from '../../integrations/contracts/ads.js';
import { MOCK_SIGNATURE_HEADER, MOCK_TIMESTAMP_HEADER, verifyMockWebhook } from '../../integrations/contracts/mockProvider.js';
import { parseSettingsKey } from '../../integrations/crypto.js';
import { listIntegrations, readSecret } from '../../integrations/store.js';
import { realNowMs, setClockForTests } from '../../lib/clock.js';
import { addDays } from '../../lib/time.js';
import { startMocks, type RunningMocks } from '../harness.js';
import { listAdsOutbox } from '../messaging/outbox.js';
import { adsModule, createAdsModule, storeAdLead } from './module.js';

// The ad platforms' contract and mock (FD-73 Part 1). No tool may carry a person, a list or a file to an ad platform:
// the walk below reads every input schema the app can send.

/** Words that name a person or a person's detail, and words that name a file (PM consult 51, decision 5). */
const PERSON_WORDS = ['first_name', 'last_name', 'phone', 'email', 'date_of_birth', 'birth', 'patient', 'lead', 'audience', 'person', 'people', 'customer', 'contact'];
const FILE_WORDS = ['file', 'csv', 'upload', 'data'];
/** The one key called `name` the contract allows: the campaign's own name on create_campaign. */
const ALLOWED_NAME = 'create_campaign.name';
/** Schema kinds that hold many values, a file, or anything at all: a transform (a preprocess's input too) takes any value. */
const NOT_SCALAR = new Set(['array', 'record', 'tuple', 'set', 'map', 'file', 'any', 'unknown', 'custom', 'function', 'promise', 'transform']);

/** Every way the schema at `path` could carry a person, a list or a file, by walking each wrapper and each key. */
function problemsOf(schema: z.core.$ZodType, path: string): string[] {
  const def = schema._zod.def as unknown as Record<string, unknown> & { type: string };
  if (NOT_SCALAR.has(def.type)) return [`${path}: ${def.type}`];
  const inner = (key: string): z.core.$ZodType => def[key] as z.core.$ZodType;
  switch (def.type) {
    case 'object': {
      const problems: string[] = [];
      // A strict object refuses keys it does not name; any other object lets them through (or strips them unseen).
      const catchall = def.catchall as z.core.$ZodType | undefined;
      if (catchall?._zod.def.type !== 'never') problems.push(`${path}: not strict`);
      for (const [key, value] of Object.entries(def.shape as Record<string, z.core.$ZodType>)) {
        const at = `${path}.${key}`;
        const lower = key.toLowerCase();
        if (lower.includes('name') && at !== ALLOWED_NAME) problems.push(`${at}: names a person`);
        for (const word of PERSON_WORDS) if (lower.includes(word)) problems.push(`${at}: names a person (${word})`);
        for (const word of FILE_WORDS) if (lower.includes(word)) problems.push(`${at}: names a file (${word})`);
        problems.push(...problemsOf(value, at));
      }
      return problems;
    }
    case 'optional':
    case 'nullable':
    case 'default':
    case 'prefault':
    case 'catch':
    case 'readonly':
    case 'nonoptional':
      return problemsOf(inner('innerType'), path);
    case 'pipe':
      return [...problemsOf(inner('in'), path), ...problemsOf(inner('out'), path)];
    case 'union':
      return (def.options as z.core.$ZodType[]).flatMap((o) => problemsOf(o, path));
    case 'intersection':
      return [...problemsOf(inner('left'), path), ...problemsOf(inner('right'), path)];
    case 'lazy':
      return problemsOf((def.getter as () => z.core.$ZodType)(), path);
    default:
      return [];
  }
}

describe('the ad platforms contract', () => {
  it('no ADS_TOOLS input accepts a person or a list', () => {
    expect(Object.entries(ADS_TOOLS).map(([name, t]) => [name, t.kind])).toEqual([
      ['list_campaigns', 'read'],
      ['campaign_stats', 'read'],
      ['list_leads', 'read'],
      ['create_campaign', 'write'],
      ['set_campaign_status', 'write'],
    ]);
    for (const [name, t] of Object.entries(ADS_TOOLS)) expect(problemsOf(t.input, name), name).toEqual([]);

    // The walk itself finds each kind of carrier, however deeply it is wrapped.
    const planted: [string, z.core.$ZodType][] = [
      ['a list of people', z.strictObject({ audience_phones: z.array(z.string()) })],
      ['a list without a telling key', z.strictObject({ targets: z.array(z.string()).optional() })],
      ['a record', z.strictObject({ extra: z.nullable(z.record(z.string(), z.string())).optional() })],
      ['a tuple in a pipe', z.strictObject({ pair: z.string().transform((s) => [s] as [string]).pipe(z.tuple([z.string()])) })],
      ['a person key', z.strictObject({ patient_id: z.string() })],
      ['an email deep inside', z.strictObject({ target: z.strictObject({ email: z.string() }).optional() })],
      ['a file key', z.strictObject({ upload: z.string() })],
      ['a data key', z.strictObject({ data: z.string() })],
      ['a name outside create_campaign', z.strictObject({ name: z.string() })],
      ['a loose object', z.object({ campaign_id: z.string() })],
      ['anything at all', z.strictObject({ campaign_id: z.unknown() })],
    ];
    for (const [what, schema] of planted) expect(problemsOf(schema, 'set_campaign_status'), what).not.toEqual([]);
  });

  it('the walk names a preprocess or a transform that could carry a list', () => {
    const numbers = ['+16025550166', '+16025550167'];
    const preprocess = z.strictObject({ campaign_id: z.preprocess((v) => JSON.stringify(v), z.string()) });
    const transform = z.strictObject({ campaign_id: z.transform((v: unknown) => String(v)) });
    // Each takes a list of numbers as it stands.
    expect([preprocess.safeParse({ campaign_id: numbers }).success, transform.safeParse({ campaign_id: numbers }).success]).toEqual([true, true]);
    expect(problemsOf(preprocess, 'set_campaign_status')).toEqual(['set_campaign_status.campaign_id: transform']);
    expect(problemsOf(transform, 'set_campaign_status')).toEqual(['set_campaign_status.campaign_id: transform']);
  });
});

const TODAY = '2026-11-10';
const NOW = Date.parse(`${TODAY}T10:00:00-07:00`);
const SEED = 20261110;
/** The mock's landing pages are FD-67's seeded pages on this invented origin (PM consult 51, decision 2). */
const ORIGIN = 'https://www.atlanticdental.example';

type Tools = typeof ADS_TOOLS;
type In<N extends keyof Tools> = z.input<Tools[N]['input']>;
type Out<N extends keyof Tools> = z.infer<Tools[N]['output']>;

const running: RunningMocks[] = [];
const clients: Client[] = [];
const servers: Server[] = [];
afterEach(async () => {
  setClockForTests(null);
  for (const c of clients.splice(0)) await c.close();
  for (const r of running.splice(0)) await r.close();
  for (const s of servers.splice(0)) await new Promise((resolve) => s.close(resolve));
});

async function boot(seed = SEED) {
  setClockForTests(() => NOW);
  const m = await startMocks({ modules: [adsModule], seed });
  running.push(m);
  const connect = async (token: string): Promise<Client> => {
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${m.url}/mcp/ads`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
    clients.push(client);
    return client;
  };
  const client = await connect(m.token('ads'));
  const raw = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
  const call = async <N extends keyof Tools>(name: N, args: In<N>): Promise<Out<N>> => {
    const res = await client.callTool({ name, arguments: args as Record<string, unknown> });
    if (res.isError) throw new Error(JSON.stringify(res.structuredContent));
    return ADS_TOOLS[name].output.parse(res.structuredContent) as Out<N>;
  };
  return { m, call, raw, connect };
}

const pageOf = (c: AdCampaign): string => {
  const u = new URL(c.final_url);
  return `${u.origin}${u.pathname}`;
};
const codeOf = (c: AdCampaign): string | null => new URL(c.final_url).searchParams.get('utm_campaign');

describe('the mock ad platforms', () => {
  it('seven campaigns and their stats are the same for one seed', async () => {
    const a = await boot();
    const b = await boot();
    const from = addDays(TODAY, -89);
    const campaigns = (await a.call('list_campaigns', {})).campaigns;
    expect(await b.call('list_campaigns', {})).toEqual({ campaigns });
    const { rows } = await a.call('campaign_stats', { from, to: TODAY });
    expect(await b.call('campaign_stats', { from, to: TODAY })).toEqual({ rows });

    // Google Ads three, Meta's two lead forms, TikTok and YouTube, each landing on one of FD-67's published pages.
    expect(campaigns.map((c) => [c.platform, c.type, pageOf(c)])).toEqual([
      ['google', 'search', `${ORIGIN}/emergency`],
      ['google', 'performance_max', `${ORIGIN}/new-patients`],
      ['google', 'local_services', `${ORIGIN}/`],
      ['meta', 'lead_form', `${ORIGIN}/invisalign`],
      ['meta', 'lead_form', `${ORIGIN}/new-patients`],
      ['tiktok', 'video', `${ORIGIN}/`],
      ['youtube', 'video', `${ORIGIN}/`],
    ]);
    expect(campaigns[0]?.name).toMatch(/^Emergency dentist/);
    expect(campaigns[1]?.name).toMatch(/^New patients/);
    expect(campaigns[3]?.name).toMatch(/^Invisalign consult/);
    expect(campaigns[4]?.name).toMatch(/^New patients/);
    // Each carries its platform, a medium and our own code, mr_ and 10 base32 characters, one code per campaign.
    for (const c of campaigns) {
      const q = new URL(c.final_url).searchParams;
      expect([q.get('utm_source'), ['cpc', 'paid_social', 'video'].includes(q.get('utm_medium') ?? '')], c.id).toEqual([c.platform, true]);
      expect(codeOf(c), c.id).toMatch(/^mr_[a-z2-7]{10}$/);
    }
    expect(new Set(campaigns.map(codeOf)).size).toBe(7);
    // Every seeded campaign was running before the 90 days.
    for (const c of campaigns) expect(Date.parse(c.created_at), c.id).toBeLessThan(Date.parse(`${from}T00:00:00-07:00`));

    // Ninety days for each of the seven, the last today. On, a day's spend is 85-100 % of the budget; off, nothing.
    expect(rows).toHaveLength(7 * 90);
    expect(new Set(rows.map((r) => r.date))).toEqual(new Set(Array.from({ length: 90 }, (_, i) => addDays(from, i))));
    for (const c of campaigns) {
      const mine = rows.filter((r) => r.campaign_id === c.id).sort((x, y) => x.date.localeCompare(y.date));
      expect(mine, c.id).toHaveLength(90);
      for (const r of mine) {
        const ran = r.spend_cents > 0;
        if (ran) expect([r.spend_cents >= 0.85 * c.daily_budget_cents, r.spend_cents <= c.daily_budget_cents, r.impressions > 0, r.clicks <= r.impressions], `${c.id} ${r.date}`).toEqual([true, true, true, true]);
        else expect([r.impressions, r.clicks], `${c.id} ${r.date}`).toEqual([0, 0]);
      }
      if (c.status === 'on') expect(mine.every((r) => r.spend_cents > 0), c.id).toBe(true);
      // Off: it stopped on some day and spent nothing since.
      else expect([mine.at(-1)?.spend_cents, mine.findIndex((r) => r.spend_cents === 0) > 0, mine.slice(mine.findIndex((r) => r.spend_cents === 0)).every((r) => r.spend_cents === 0)], c.id).toEqual([0, true, true]);
    }
    expect(campaigns.filter((c) => c.status === 'off').map((c) => c.platform)).toEqual(['tiktok']);

    // Another seed: the same seven on the same pages, every code another.
    const other = (await (await boot(SEED + 1)).call('list_campaigns', {})).campaigns;
    expect(other.map(pageOf)).toEqual(campaigns.map(pageOf));
    for (const [i, c] of other.entries()) expect(codeOf(c), c.id).not.toBe(codeOf(campaigns[i] as AdCampaign));
  });

  it('create and status replay on their key', async () => {
    const { call, raw } = await boot();
    const input = {
      platform: 'google',
      type: 'search',
      name: 'Root canal · Phoenix',
      daily_budget_cents: 2500,
      final_url: `${ORIGIN}/emergency?utm_source=google&utm_medium=cpc&utm_campaign=mr_abcdefghij`,
      idempotency_key: 'ads:create:0b5c6a1e-3f7d-4e2a-9c1b-5d8e7f6a4b3c',
    } as const;
    const count = async (): Promise<number> => (await call('list_campaigns', {})).campaigns.length;
    const codeOfError = (res: Awaited<ReturnType<typeof raw>>): unknown => [res.isError, (res.structuredContent as { code?: string } | undefined)?.code];

    const first = await call('create_campaign', input);
    expect(first.campaign).toMatchObject({ platform: 'google', type: 'search', name: 'Root canal · Phoenix', status: 'on', daily_budget_cents: 2500, final_url: input.final_url, created_at: new Date(NOW).toISOString() });
    expect(await count()).toBe(8);
    // The same key with the same input answers the first result and makes nothing more.
    expect(await call('create_campaign', input)).toEqual(first);
    expect(await count()).toBe(8);
    // The same key with another input is a conflict, and makes nothing.
    expect(codeOfError(await raw('create_campaign', { ...input, daily_budget_cents: 3000 }))).toEqual([true, 'conflict']);
    expect(codeOfError(await raw('create_campaign', { ...input, name: 'Root canal · Tempe' }))).toEqual([true, 'conflict']);
    expect(await count()).toBe(8);
    // Another key is another campaign.
    const second = await call('create_campaign', { ...input, idempotency_key: 'ads:create:second' });
    expect(second.campaign.id).not.toBe(first.campaign.id);
    expect(await count()).toBe(9);

    const id = first.campaign.id;
    const offArgs = { campaign_id: id, status: 'off', idempotency_key: `ads:status:${id}:off:2026-11-10T10:00` } as const;
    const off = await call('set_campaign_status', offArgs);
    expect(off).toEqual({ campaign: { ...first.campaign, status: 'off' } });
    expect((await call('set_campaign_status', { campaign_id: id, status: 'on', idempotency_key: `ads:status:${id}:on:2026-11-10T10:01` })).campaign.status).toBe('on');
    // A replay of the first switch answers its first result and switches nothing.
    expect(await call('set_campaign_status', offArgs)).toEqual(off);
    expect((await call('list_campaigns', {})).campaigns.find((c) => c.id === id)?.status).toBe('on');
    // Its key with another input, or a create's key, is a conflict; an unknown campaign is not found.
    expect(codeOfError(await raw('set_campaign_status', { ...offArgs, status: 'on' }))).toEqual([true, 'conflict']);
    expect(codeOfError(await raw('set_campaign_status', { ...offArgs, campaign_id: 'ad_0001' }))).toEqual([true, 'conflict']);
    expect(codeOfError(await raw('set_campaign_status', { ...offArgs, idempotency_key: input.idempotency_key }))).toEqual([true, 'conflict']);
    expect(codeOfError(await raw('set_campaign_status', { campaign_id: 'ad_9999', status: 'off', idempotency_key: 'ads:status:unknown' }))).toEqual([true, 'not_found']);
    expect((await call('list_campaigns', {})).campaigns.find((c) => c.id === 'ad_0001')?.status).toBe('on');
  });

  it('the tools need the token', async () => {
    const { m, connect } = await boot();
    const url = `${m.url}/mcp/ads`;
    const init = { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) };
    expect((await fetch(url, init)).status).toBe(401);
    expect((await fetch(url, { ...init, headers: { ...init.headers, authorization: 'Bearer wrong' } })).status).toBe(401);
    expect((await fetch(url, { ...init, headers: { ...init.headers, authorization: `Bearer ${m.adminToken}` } })).status).toBe(401);
    // The right token lists the five tools.
    const ok = await connect(m.token('ads'));
    expect((await ok.listTools()).tools.map((t) => t.name).sort()).toEqual(['campaign_stats', 'create_campaign', 'list_campaigns', 'list_leads', 'set_campaign_status']);
  });

  it('list_leads reads from since, oldest first, at most 200', async () => {
    const { m, call, raw } = await boot();
    const first = ['Ondine', 'Brisco', 'Tamsin', 'Quill', 'Marlowe'];
    const stored = [];
    // 205 leads a second apart, on the two Meta lead forms in turn.
    for (let i = 0; i < 205; i++) {
      setClockForTests(() => NOW + i * 1000);
      stored.push(
        storeAdLead(m.ctx, {
          campaign_id: i % 2 === 0 ? 'ad_0004' : 'ad_0005',
          first_name: first[i % first.length] as string,
          last_name: 'Vantorre',
          phone: `+1602555${String(100 + (i % 100)).padStart(4, '0')}`,
          message: 'Do you have an opening next week?',
          locale: i % 3 === 0 ? 'es' : 'en',
        }),
      );
    }
    expect(stored[0]).toMatchObject({ campaign_id: 'ad_0004', platform: 'meta', created_at: new Date(NOW).toISOString(), first_name: 'Ondine', phone: '+16025550100', locale: 'es' });
    expect(stored[0]?.id).toMatch(/^lead_[A-Za-z0-9]{8,40}$/);
    expect(stored[0]).not.toHaveProperty('email');

    // From the first: 200 of the 205, oldest first, as they were stored.
    const all = (await call('list_leads', { since: new Date(NOW).toISOString() })).leads;
    expect(all).toEqual(stored.slice(0, 200));
    // From the 11th (since is included); a limit; and nothing from after the last.
    expect((await call('list_leads', { since: new Date(NOW + 10_000).toISOString() })).leads).toEqual(stored.slice(10, 205));
    expect((await call('list_leads', { since: new Date(NOW + 10_000).toISOString(), limit: 3 })).leads).toEqual(stored.slice(10, 13));
    expect((await call('list_leads', { since: new Date(NOW + 205_000).toISOString() })).leads).toEqual([]);
    // More than 200 at once is refused.
    expect((await raw('list_leads', { since: new Date(NOW).toISOString(), limit: 201 })).isError).toBe(true);

    // Two leads in the same millisecond come in id order.
    setClockForTests(() => NOW + 300_000);
    const twins = [storeAdLead(m.ctx, { campaign_id: 'ad_0004', first_name: 'Ysolde', phone: '+16025550199', locale: 'en' }), storeAdLead(m.ctx, { campaign_id: 'ad_0004', first_name: 'Corvin', email: 'corvin@example.com', locale: 'en' })];
    expect((await call('list_leads', { since: new Date(NOW + 300_000).toISOString() })).leads).toEqual([...twins].sort((x, y) => x.id.localeCompare(y.id)));

    // A lead for no campaign, or with a field the form does not have, is not stored.
    expect(() => storeAdLead(m.ctx, { campaign_id: 'ad_9999', first_name: 'Ysolde', locale: 'en' })).toThrow();
    expect(() => storeAdLead(m.ctx, { campaign_id: 'ad_0004', first_name: 'Ysolde', locale: 'en', date_of_birth: '1990-01-01' } as never)).toThrow();
    expect((await call('list_leads', { since: new Date(NOW).toISOString(), limit: 200 })).leads).toHaveLength(200);
    expect((await call('list_leads', { since: new Date(NOW + 300_000).toISOString() })).leads).toHaveLength(2);
  });

  it('reset clears the created campaigns and the leads', async () => {
    const { m, call } = await boot();
    const seeded = (await call('list_campaigns', {})).campaigns;
    const create = {
      platform: 'meta',
      type: 'lead_form',
      name: 'Whitening · lead form',
      daily_budget_cents: 1800,
      final_url: `${ORIGIN}/new-patients?utm_source=meta&utm_medium=paid_social&utm_campaign=mr_bcdefghijk`,
      idempotency_key: 'ads:create:before-reset',
    } as const;
    const made = await call('create_campaign', create);
    await call('set_campaign_status', { campaign_id: 'ad_0001', status: 'off', idempotency_key: 'ads:status:ad_0001:off:x' });
    storeAdLead(m.ctx, { campaign_id: 'ad_0004', first_name: 'Perpetua', phone: '+16235550142', locale: 'en' });
    expect((await call('list_leads', { since: '2000-01-01T00:00:00Z' })).leads).toHaveLength(1);

    const res = await fetch(`${m.url}/admin/reset`, { method: 'POST', headers: { authorization: `Bearer ${m.adminToken}` } });
    expect(res.status).toBeLessThan(300);
    // The seven again, as seeded: the created one gone, the switch undone, and no lead.
    expect((await call('list_campaigns', {})).campaigns).toEqual(seeded);
    expect((await call('list_leads', { since: '2000-01-01T00:00:00Z' })).leads).toEqual([]);
    // The keys went too: the same create makes a campaign again, with the first id after the seven.
    const again = await call('create_campaign', create);
    expect(again.campaign.id).toBe(made.campaign.id);
    expect((await call('list_campaigns', {})).campaigns).toHaveLength(8);
  });

  it('campaign_stats spans at most 93 days, never after today, and follows the switches', async () => {
    const { call, raw } = await boot();
    const yesterday = addDays(TODAY, -1);
    expect((await call('campaign_stats', { from: addDays(TODAY, -92), to: TODAY })).rows).toHaveLength(7 * 93);
    const refused = async (from: string, to: string): Promise<unknown> => {
      const res = await raw('campaign_stats', { from, to });
      return [res.isError, (res.structuredContent as { code?: string } | undefined)?.code];
    };
    expect(await refused(addDays(TODAY, -93), TODAY)).toEqual([true, 'invalid_args']);
    expect(await refused(TODAY, yesterday)).toEqual([true, 'invalid_args']);
    // A range past today stops at today; one wholly after it is empty.
    const ahead = (await call('campaign_stats', { from: yesterday, to: addDays(TODAY, 5) })).rows;
    expect([...new Set(ahead.map((r) => r.date))]).toEqual([yesterday, TODAY]);
    expect((await call('campaign_stats', { from: addDays(TODAY, 1), to: addDays(TODAY, 5) })).rows).toEqual([]);

    // Switched off today: nothing spent today, yesterday unchanged; on again, today reads as before.
    const day = async (id: string, date: string) => (await call('campaign_stats', { from: date, to: date })).rows.find((r) => r.campaign_id === id);
    const before = [await day('ad_0001', yesterday), await day('ad_0001', TODAY)];
    expect(before[1]?.spend_cents).toBeGreaterThan(0);
    await call('set_campaign_status', { campaign_id: 'ad_0001', status: 'off', idempotency_key: 'k-off' });
    expect([await day('ad_0001', yesterday), await day('ad_0001', TODAY)]).toEqual([before[0], { campaign_id: 'ad_0001', date: TODAY, spend_cents: 0, impressions: 0, clicks: 0 }]);
    await call('set_campaign_status', { campaign_id: 'ad_0001', status: 'on', idempotency_key: 'k-on' });
    expect([await day('ad_0001', yesterday), await day('ad_0001', TODAY)]).toEqual(before);

    // A created campaign has rows from the day it was created, and a day more as the days pass.
    const { campaign } = await call('create_campaign', {
      platform: 'youtube',
      type: 'video',
      name: 'Kids visits · 15 s',
      daily_budget_cents: 900,
      final_url: `${ORIGIN}/?utm_source=youtube&utm_medium=video&utm_campaign=mr_cdefghijkl`,
      idempotency_key: 'k-create',
    });
    const datesOf = async (to: string) => (await call('campaign_stats', { from: addDays(TODAY, -5), to })).rows.filter((r) => r.campaign_id === campaign.id).map((r) => r.date);
    expect(await datesOf(addDays(TODAY, 5))).toEqual([TODAY]);
    setClockForTests(() => NOW + 2 * 86_400_000);
    expect(await datesOf(addDays(TODAY, 5))).toEqual([TODAY, addDays(TODAY, 1), addDays(TODAY, 2)]);
  });

  it('a seeded app gets the Paid ads (mock) connector at /mcp/ads, with the webhook secret sealed', async () => {
    const { m } = await boot();
    const webhookSecret = m.ctx.secret('MOCK_ADS_WEBHOOK_SECRET');
    const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: m.url, MOCK_ADS_TOKEN: m.token('ads'), MOCK_ADS_WEBHOOK_SECRET: webhookSecret });
    const { deps, tmp } = makeDeps({ env });
    try {
      const key = parseSettingsKey(env.SETTINGS_KEY);
      expect(seedConnectorsFromEnv(deps.db, env, key).created).toContain('ads');
      const row = listIntegrations(deps.db).find((i) => i.role === 'ads');
      expect(row).toMatchObject({
        kind: 'connector',
        provider: 'mcp',
        name: 'Ads (mock)',
        enabled: true,
        config: { url: `${m.url}/mcp/ads` },
        secrets: [
          { name: 'auth_header', set: true },
          { name: 'webhook_secret', set: true },
        ],
      });
      expect(readSecret(deps.db, key, row!.id, 'auth_header')).toBe(`Bearer ${m.token('ads')}`);
      expect(readSecret(deps.db, key, row!.id, 'webhook_secret')).toBe(webhookSecret);
      // The app reaches the mock through the role: the seven campaigns, through the contract's own schemas.
      const res = await deps.connectors.forRole('ads')?.call('list_campaigns', {});
      expect(res?.ok && res.value.campaigns.map((c) => c.id)).toEqual(['ad_0001', 'ad_0002', 'ad_0003', 'ad_0004', 'ad_0005', 'ad_0006', 'ad_0007']);
    } finally {
      await deps.connectors.close();
      tmp.cleanup();
    }
  });

  it('a sim lead is delivered signed and retried', async () => {
    // The app's side: refuses the first attempt, takes the next.
    const hits: { path: string; signature: string; timestamp: string; body: string; status: number }[] = [];
    const app = createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString('utf8')));
      req.on('end', () => {
        const status = hits.length === 0 ? 503 : 200;
        hits.push({ path: req.url ?? '', signature: String(req.headers[MOCK_SIGNATURE_HEADER]), timestamp: String(req.headers[MOCK_TIMESTAMP_HEADER]), body, status });
        res.writeHead(status).end('{}');
      });
    });
    servers.push(app);
    await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}/webhooks`;
    // A clock that runs from NOW: the retry waits on real time, which a frozen clock never reaches.
    const t0 = Date.now();
    setClockForTests(() => NOW + (Date.now() - t0));
    const m = await startMocks({ modules: [createAdsModule({ pollMs: 20, retryDelaysMs: [20] })], seed: SEED, env: { MOCKS_APP_WEBHOOK_BASE: base } });
    running.push(m);

    const lead = storeAdLead(m.ctx, { campaign_id: 'ad_0004', first_name: 'Ondine', last_name: 'Vantorre', phone: '+16025550142', message: 'Is a Saturday visit open?', locale: 'es' });
    // The receiver records a hit before its answer reaches the mock, and only a 2xx makes the outbox read delivered.
    const delivered = () => listAdsOutbox(m.ctx).map((e) => e.state).join() === 'delivered';
    for (let i = 0; i < 300 && (hits.length < 2 || !delivered()); i++) await new Promise((r) => setTimeout(r, 10));

    expect(hits.map((h) => [h.path, h.status])).toEqual([
      ['/webhooks/connectors/ads/mock', 503],
      ['/webhooks/connectors/ads/mock', 200],
    ]);
    const secret = m.ctx.secret('MOCK_ADS_WEBHOOK_SECRET');
    for (const h of hits) {
      expect(verifyMockWebhook(secret, { signature: h.signature, timestamp: h.timestamp }, h.body, realNowMs())).toEqual({ ok: true });
      // Signed under the ads secret itself: another secret does not verify it.
      expect(verifyMockWebhook('z'.repeat(48), { signature: h.signature, timestamp: h.timestamp }, h.body, realNowMs()).ok).toBe(false);
      // The event is the app's own contract, and carries the lead as the platform stored it.
      expect(AdLeadEvent.parse(JSON.parse(h.body))).toEqual({ type: 'ad.lead', event_id: expect.any(String), lead });
    }
    expect(lead).toMatchObject({ campaign_id: 'ad_0004', platform: 'meta', first_name: 'Ondine', phone: '+16025550142', locale: 'es' });
    // One event across the retry, each attempt signed afresh.
    expect(new Set(hits.map((h) => (JSON.parse(h.body) as { event_id: string }).event_id)).size).toBe(1);
    expect(new Set(hits.map((h) => h.timestamp)).size).toBe(2);
    expect(listAdsOutbox(m.ctx).map((e) => [e.event.lead.id, e.state, e.attempts, e.last_status])).toEqual([[lead.id, 'delivered', 2, 200]]);
  });
});
