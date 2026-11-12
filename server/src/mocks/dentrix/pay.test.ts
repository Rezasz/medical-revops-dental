// Dentrix Pay (demo) (FD-50): the payment link tool and the public pay page, over the real mocks app and real HTTP.
// The clock is frozen on Tuesday 2026-11-10 10:00 in Phoenix and moved by hand.

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';
import { Writable } from 'node:stream';
import { pino } from 'pino';
import { freezeClock } from '../../../test/helpers.js';
import type { Balance, Patient, Practice } from '../../integrations/contracts/pms.js';
import { PaymentLink } from '../../integrations/contracts/pms.js';
import { nowMs, setClockForTests } from '../../lib/clock.js';
import { buildMocksApp, createMockContext } from '../app.js';
import { parseMocksEnv } from '../env.js';
import { startMocks, type RunningMocks } from '../harness.js';
import { openMocksStore } from '../store.js';
import { dentrixModule } from './module.js';
import { createPaymentLink } from './pay.js';

const NOW_ISO = '2026-11-10T17:00:00.000Z'; // Tuesday 10:00 in Phoenix
const DAY = 86_400_000;
const EXPIRED = 'This link has expired. Please call the office.';

const running: RunningMocks[] = [];
const clients: Client[] = [];
let at = Date.parse(NOW_ISO);
let restore: (() => void) | null = null;
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close();
  for (const r of running.splice(0)) await r.close();
  restore?.();
  restore = null;
  setClockForTests(null);
});

interface Rig {
  m: RunningMocks;
  /** A patient of the mock dataset made invented: a name no page may carry, and a balance in known cents. */
  patient: Patient;
  call(name: string, args: Record<string, unknown>): Promise<{ isError: boolean; body: Record<string, unknown> }>;
}

const NAME = { first_name: 'Zorbit', last_name: 'Quillfeather' };
const BALANCE: Balance = { patient_id: '', as_of: '2026-10-01', total_cents: 123_450, aging: { d0_30: 3_450, d31_60: 20_000, d61_90: 40_000, d90_plus: 60_000 } };

async function boot(): Promise<Rig> {
  restore = freezeClock(NOW_ISO);
  at = Date.parse(NOW_ISO);
  // A clock that moves by hand: still the test's own, put back in afterEach.
  setClockForTests(() => at);
  const m = await startMocks({ modules: [dentrixModule] });
  running.push(m);
  const base = m.store.list<Patient>('patient').find((p) => p.status === 'active') as Patient;
  const patient: Patient = { ...base, ...NAME };
  m.store.put('patient', patient.id, patient);
  m.store.put('balance', patient.id, { ...BALANCE, patient_id: patient.id });
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${m.url}/mcp/dentrix`), { requestInit: { headers: { authorization: `Bearer ${m.token('dentrix')}` } } }),
  );
  clients.push(client);
  return {
    m,
    patient,
    async call(name, args) {
      const result = await client.callTool({ name, arguments: args });
      return { isError: result.isError === true, body: result.structuredContent as Record<string, unknown> };
    },
  };
}

const newLink = async (r: Rig, key: string, patient = r.patient.id): Promise<PaymentLink> => {
  const out = await r.call('create_payment_link', { patient_id: patient, idempotency_key: key });
  expect(out.isError, JSON.stringify(out.body)).toBe(false);
  return PaymentLink.parse((out.body as { link: unknown }).link);
};

interface Answer {
  status: number;
  body: string;
  headers: Headers;
}
async function http(method: 'GET' | 'POST', url: string): Promise<Answer> {
  const res = await fetch(url, method === 'POST' ? { method, headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: '' } : { method });
  return { status: res.status, body: await res.text(), headers: res.headers };
}

/** Every answer of the pay path, a refusal included, keeps a capability link out of caches and referrers. */
function expectPrivate(a: Answer, label: string): void {
  expect(a.headers.get('cache-control'), label).toBe('no-store');
  expect(a.headers.get('referrer-policy'), label).toBe('no-referrer');
  expect(a.headers.get('content-type'), label).toMatch(/^text\/html/);
}

const idOf = (url: string): string => new URL(url).pathname.split('/').at(-1) as string;

describe('the Dentrix Pay (demo) payment link', () => {
  it('a link is unguessable and lasts 14 days', async () => {
    const r = await boot();
    const link = await newLink(r, 'paylink:run1:start');

    // The link is the mocks' own public URL and the path of the pay page; the id is 16 random bytes in base64url.
    expect(link.url.startsWith(`${r.m.env.MOCKS_PUBLIC_URL}/dentrix/pay/`)).toBe(true);
    const id = idOf(link.url);
    expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(Buffer.from(id, 'base64url')).toHaveLength(16);
    // Fourteen days to the millisecond, on the mocks' clock; never thirty.
    expect(link.expires_at).toBe(new Date(at + 14 * DAY).toISOString());
    expect(r.m.store.get('pay_link', id)).toEqual({ id, patient_id: r.patient.id, created_at: NOW_ISO, expires_at: link.expires_at, paid_at: null });

    // Many links: no two alike, and no byte position of the id is a counter or a constant.
    const ids = Array.from({ length: 40 }, () => idOf(createPaymentLink(r.m.ctx, r.patient.id).url));
    expect(new Set(ids).size).toBe(40);
    for (let i = 0; i < 16; i += 1) {
      const column = new Set(ids.map((x) => Buffer.from(x, 'base64url')[i]));
      expect(column.size, `byte ${i}`).toBeGreaterThan(8);
    }

    // A second mocks process with the same seed hands out other ids: the id is not drawn from anything reproducible.
    const again = await boot();
    const other = idOf((await newLink(again, 'paylink:run1:start')).url);
    expect(other).not.toBe(id);
    for (const x of ids) expect(other).not.toBe(x);
  });

  it('the same key answers the same link, another key another link, and an unknown patient is not_found', async () => {
    const r = await boot();
    const first = await newLink(r, 'paylink:7:start');
    at += 60_000;
    // A retry of the same step gets the very link back, with its first expiry; nothing is written for it.
    const before = r.m.store.list('pay_link').length;
    expect(await newLink(r, 'paylink:7:start')).toEqual(first);
    expect(r.m.store.list('pay_link')).toHaveLength(before);
    // The next step is a new link.
    const next = await newLink(r, 'paylink:7:2026-11-10T17:01:00.000Z');
    expect(next.url).not.toBe(first.url);
    expect(r.m.store.list('pay_link')).toHaveLength(before + 1);

    const missing = await r.call('create_payment_link', { patient_id: 'pat_nobody', idempotency_key: 'paylink:8:start' });
    expect(missing).toMatchObject({ isError: true, body: { code: 'not_found' } });
    expect(JSON.stringify(missing.body)).not.toContain('pat_nobody');
    expect(r.m.store.list('pay_link')).toHaveLength(before + 1);
    // The tool takes no amount.
    expect((await r.call('create_payment_link', { patient_id: r.patient.id, idempotency_key: 'paylink:9:start', amount_cents: 5 })).isError).toBe(true);
  });

  it('the page shows the balance; paying zeroes it and lists a change', async () => {
    const r = await boot();
    const { url } = await newLink(r, 'paylink:1:start');
    const page = await http('GET', url);
    expect(page.status).toBe(200);
    expectPrivate(page, 'page');
    const practice = r.m.store.get<Practice>('practice', 'practice')?.name as string;
    expect(practice.length).toBeGreaterThan(0);
    expect(page.body).toContain('Demo — no real payment');
    expect(page.body).toContain(practice);
    expect(page.body).toContain('Balance due: $1234.50');
    expect(page.body).toContain('Pay now (demo)');
    // A form that posts to the page's own path.
    expect(page.body).toMatch(new RegExp(`<form method="post" action="/dentrix/pay/${idOf(url)}"`));
    // Seeing the page pays nothing and changes nothing.
    expect(r.m.store.get<Balance>('balance', r.patient.id)?.total_cents).toBe(123_450);

    const head = r.m.store.changesSince(0).at(-1)?.seq as number;
    at += 2 * DAY; // paid on the 12th, so the as_of moves
    const paid = await http('POST', url);
    expect(paid.status).toBe(200);
    expectPrivate(paid, 'paid');
    expect(paid.body).toContain('Paid (demo)');
    expect(paid.body).not.toContain('Pay now (demo)');
    expect(paid.body).not.toMatch(/\$\d/);

    // The ledger: zero in total and in every bucket, as of the mocks' today.
    expect(r.m.store.get<Balance>('balance', r.patient.id)).toEqual({
      patient_id: r.patient.id,
      as_of: '2026-11-12',
      total_cents: 0,
      aging: { d0_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0 },
    });
    expect(r.m.store.get<{ paid_at: string | null }>('pay_link', idOf(url))?.paid_at).toBe(new Date(at).toISOString());

    // The change Dentrix lists, keyed by the patient, is what FD-18's incremental sync reads.
    const listed = await r.call('list_changes', { since: head, kinds: ['balance'] });
    expect(listed.isError).toBe(false);
    expect((listed.body as { changes: unknown[] }).changes).toEqual([
      { seq: expect.any(Number), kind: 'balance', id: r.patient.id, op: 'update', at: new Date(at).toISOString(), patient_id: r.patient.id },
    ]);
    // And the tool's own view of the ledger agrees.
    const balances = (await r.call('list_balances', {})).body as { balances: Balance[] };
    expect(balances.balances.find((b) => b.patient_id === r.patient.id)?.total_cents).toBe(0);
  });

  it('an unknown, expired or paid link is a 404 page with no name', async () => {
    const r = await boot();
    const own = await newLink(r, 'paylink:2:start');
    const second = await newLink(r, 'paylink:3:start');
    const ledger = (): number | undefined => r.m.store.get<Balance>('balance', r.patient.id)?.total_cents;

    const refused = async (url: string, label: string): Promise<void> => {
      for (const method of ['GET', 'POST'] as const) {
        const a = await http(method, url);
        expect(a.status, `${label} ${method}`).toBe(404);
        expectPrivate(a, `${label} ${method}`);
        expect(a.body, `${label} ${method}`).toContain(EXPIRED);
        // No patient name, no amount, no practice detail: nothing to tell a stranger who guessed.
        expect(a.body, `${label} ${method}`).not.toMatch(/Zorbit|Quillfeather|\$\d|Balance due/);
      }
    };

    // Unknown: well formed, and not.
    await refused(`${r.m.env.MOCKS_PUBLIC_URL}/dentrix/pay/${'A'.repeat(22)}`, 'unknown');
    await refused(`${r.m.env.MOCKS_PUBLIC_URL}/dentrix/pay/x`, 'short');

    // Paid: the first answer paid it, the next is a refusal and the page is gone.
    expect((await http('POST', own.url)).status).toBe(200);
    expect(ledger()).toBe(0);
    r.m.store.put('balance', r.patient.id, { ...BALANCE, patient_id: r.patient.id, as_of: '2026-11-10' });
    await refused(own.url, 'paid');
    // A paid link's second POST does not zero a balance that has grown since.
    expect(ledger()).toBe(123_450);

    // Expired: valid to the last millisecond, gone at the 14 days.
    at = Date.parse(own.expires_at) - 1;
    expect((await http('GET', second.url)).status).toBe(200);
    at = Date.parse(second.expires_at);
    await refused(second.url, 'expired');
    expect(ledger()).toBe(123_450);
    expect(r.m.store.get<{ paid_at: string | null }>('pay_link', idOf(second.url))?.paid_at).toBeNull();
  });

  it('every value on the page is escaped', async () => {
    const r = await boot();
    const { url } = await newLink(r, 'paylink:4:start');
    r.m.store.put('practice', 'practice', { ...(r.m.store.get<Practice>('practice', 'practice') as Practice), name: `<script>alert('x')</script> & "Co"` });
    const page = await http('GET', url);
    expect(page.status).toBe(200);
    expect(page.body).not.toContain('<script>');
    expect(page.body).toContain('&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt; &amp; &quot;Co&quot;');
  });

  it('no mock log line carries a link id', async () => {
    restore = freezeClock(NOW_ISO);
    const lines: string[] = [];
    const log = pino({ level: 'trace' }, new Writable({ write: (chunk, _e, cb) => (lines.push(String(chunk)), cb()) }));
    const env = parseMocksEnv({
      MOCKS_DATA_DIR: 'unused',
      MOCKS_ADMIN_TOKEN: 'a'.repeat(48),
      MOCKS_PUBLIC_URL: 'http://mocks.test',
    });
    if (!env.ok) throw new Error(env.problems.join('; '));
    const store = openMocksStore(':memory:');
    const tokens = { dentrix: 'd'.repeat(48) };
    const app = await buildMocksApp({ env: env.env, store, modules: [dentrixModule], tokens, log });
    try {
      const ctx = createMockContext({ env: env.env, store, log, tokens }, []);
      const patient = store.list<Patient>('patient')[0] as Patient;
      const link = createPaymentLink(ctx, patient.id);
      const id = idOf(link.url);
      const path = new URL(link.url).pathname;
      expect((await app.inject({ method: 'GET', url: path })).statusCode).toBe(200);
      expect((await app.inject({ method: 'POST', url: path, headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: '' })).statusCode).toBe(200);
      expect((await app.inject({ method: 'GET', url: path })).statusCode).toBe(404);
      expect((await app.inject({ method: 'GET', url: `/dentrix/pay/${'B'.repeat(22)}` })).statusCode).toBe(404);
      // The requests were logged (so this is not a silent logger), by method, status and a path with no id.
      const requests = lines.filter((l) => l.includes('"request"')).map((l) => JSON.parse(l) as { method: string; path: string; status: number });
      expect(requests.filter((q) => q.path.startsWith('/dentrix/pay/')).map((q) => [q.method, q.status])).toEqual([
        ['GET', 200],
        ['POST', 200],
        ['GET', 404],
        ['GET', 404],
      ]);
      expect(lines.join('')).not.toContain(id);
      expect(lines.join('')).not.toContain('B'.repeat(22));
      expect(nowMs()).toBe(Date.parse(NOW_ISO));
    } finally {
      await app.close();
      store.close();
    }
  });
});
