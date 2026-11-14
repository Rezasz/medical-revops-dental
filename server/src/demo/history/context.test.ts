import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { captureLogger, freezeClock, makeDeps, seedAgent, testEnv, type TestDeps } from '../../../test/helpers.js';
import { openHistoryRig, type HistoryRig } from '../../../test/history-rig.js';
import type { RoleClient } from '../../connectors/client.js';
import type { ConnectorRegistry } from '../../connectors/registry.js';
import type { ConnectorRole } from '../../connectors/roles.js';
import { seedConnectorsFromEnv } from '../../connectors/seed.js';
import { openPatientConversation } from '../../conversations/core.js';
import { listTeams, setTeamMembers } from '../../conversations/teams.js';
import { runFullSync } from '../../crm/sync.js';
import { parseSettingsKey } from '../../integrations/crypto.js';
import type { Appointment, Patient } from '../../integrations/contracts/pms.js';
import { seedCampaigns, statsRows } from '../../mocks/ads/generate.js';
import { dentrixModule } from '../../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../../mocks/harness.js';
import { seedAtlanticSetup } from '../../seed/atlanticSetup.js';
import { seedWorkflows } from '../../workflows/store.js';
import { buildHistoryContext, HistoryContextError } from './context.js';
import { planDay } from './run.js';
import { PRACTICE_TIME_ZONE } from '../../contracts.js';
import { addDays } from '../../lib/time.js';

const TODAY = '2026-11-10'; // a Tuesday
const DAY = 86_400_000;
const SEED = 20261110;
/** 10:00 in Phoenix, the practice's zone (UTC-7 all year) */
const ANCHOR = new Date(`${TODAY}T17:00:00.000Z`);

let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
});

interface Call {
  tool: string;
  args: { from: string; to: string };
}

/** The real registry, with every list_appointments call written down. */
function recording(real: ConnectorRegistry, calls: Call[]): ConnectorRegistry {
  return {
    forRole<R extends ConnectorRole>(role: R): RoleClient<R> | null {
      const client = real.forRole(role);
      if (!client) return null;
      return {
        async call(tool, args, signal) {
          calls.push({ tool: String(tool), args: args as Call['args'] });
          return client.call(tool, args, signal);
        },
        listServerTools: (signal) => client.listServerTools(signal),
      };
    },
    status: () => real.status(),
    reload: () => real.reload(),
    close: () => real.close(),
  };
}

interface Rig {
  deps: TestDeps;
  mocks: RunningMocks;
  calls: Call[];
  staff: number[];
}

/** The app over a real database and the in-process mock Dentrix, the mirror synced, the Atlantic setup and workflows seeded. */
async function rig(opts: { sync?: boolean } = {}): Promise<Rig> {
  cleanups.push(freezeClock(`${TODAY}T10:00:00-07:00`));
  const mocks = await startMocks({ modules: [dentrixModule] });
  cleanups.push(() => mocks.close());
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_DENTRIX_TOKEN: mocks.token('dentrix') });
  const { deps, tmp } = makeDeps({ env });
  const real = deps.connectors;
  cleanups.push(async () => {
    await real.close();
    tmp.cleanup();
  });
  seedConnectorsFromEnv(tmp.db, env, parseSettingsKey(env.SETTINGS_KEY));
  if (opts.sync !== false) expect((await runFullSync(deps)).ok).toBe(true);
  seedAtlanticSetup(tmp.db);
  // Invented staff on Billing: the Atlantic seed's own members are real names, which a test never reads.
  const staff = [seedAgent(tmp.db, { first_name: 'Quill', last_name: 'Invented' }).id, seedAgent(tmp.db, { first_name: 'Wren', last_name: 'Invented' }).id];
  const billing = listTeams(tmp.db).find((t) => t.key === 'billing');
  setTeamMembers(tmp.db, billing!.id, staff.map((staff_id, i) => ({ staff_id, is_lead: i === 0 })));
  seedWorkflows(tmp.db, 'atlantic');
  const calls: Call[] = [];
  deps.connectors = recording(real, calls);
  return { deps, mocks, calls, staff };
}

/** The mock's wall clock for an instant: Phoenix is UTC-7 all year. */
const localDay = (iso: string): string => new Date(Date.parse(iso) - 7 * 3_600_000).toISOString().slice(0, 10);
const daysApart = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);

describe('the history context', () => {
  it('the context reads the bookings in spans of 62 days or less, and holds only free numbers', async () => {
    const r = await rig();
    const ctx = await buildHistoryContext(r.deps, { seed: SEED, anchor: ANCHOR, days: 91 });

    // The window: 91 whole practice days, the last the day before the anchor's own.
    expect(ctx.seed).toBe(SEED);
    expect(ctx.anchor).toEqual(ANCHOR);
    expect(ctx.from).toBe('2026-08-11');
    expect(ctx.to).toBe('2026-11-09');
    expect(daysApart(ctx.from, ctx.to) + 1).toBe(91);

    // Every Dentrix read is list_appointments, each span 62 days or less apart (the tool's own rule), joined end to end.
    expect(r.calls.length).toBeGreaterThanOrEqual(2);
    expect(r.calls.every((c) => c.tool === 'list_appointments')).toBe(true);
    for (const c of r.calls) {
      expect(daysApart(c.args.from, c.args.to), `${c.args.from}..${c.args.to}`).toBeGreaterThanOrEqual(0);
      expect(daysApart(c.args.from, c.args.to)).toBeLessThanOrEqual(62);
    }
    expect(r.calls[0]?.args.from).toBe(ctx.from);
    r.calls.slice(1).forEach((c, i) => expect(daysApart((r.calls[i] as Call).args.to, c.args.from)).toBe(1));
    expect(daysApart(ctx.to, (r.calls[r.calls.length - 1] as Call).args.to)).toBeGreaterThanOrEqual(40);

    // The bookings, worked out from the mock's own store: the assistant's and the online page's, made in the window.
    const expected = r.mocks.store
      .list<Appointment>('appointment')
      .filter((a) => a.booked_by !== 'staff' && localDay(a.created_at) >= ctx.from && localDay(a.created_at) <= ctx.to && a.date >= localDay(a.created_at))
      .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
    expect(expected.length).toBeGreaterThan(150);
    expect(ctx.bookings.map((b) => b.appointment_id)).toEqual(expected.map((a) => a.id));
    const first = ctx.bookings[0] as (typeof ctx.bookings)[number];
    const source = expected[0] as Appointment;
    expect(first).toEqual({
      appointment_id: source.id,
      patient_id: source.patient_id,
      booked_by: source.booked_by,
      created_at: source.created_at,
      date: source.date,
      start: source.start,
      type: source.type,
      end: source.end,
      provider_id: source.provider_id,
      operatory_id: source.operatory_id,
    });
    expect(new Set(ctx.bookings.map((b) => b.booked_by))).toEqual(new Set(['assistant', 'online']));

    // The patients: the mirror's, with only the two languages the planners write.
    const mock = r.mocks.store.list<Patient>('patient');
    expect(ctx.patients.map((p) => p.id).sort()).toEqual(mock.map((p) => p.id).sort());
    expect(new Set(ctx.patients.map((p) => p.lang))).toEqual(new Set(['en', 'es']));
    const spanish = new Set(mock.filter((p) => p.preferred_language === 'es').map((p) => p.id));
    for (const p of ctx.patients) expect(p.lang, p.id).toBe(spanish.has(p.id) ? 'es' : 'en');

    // Free numbers: the invented pool minus what the mock's patients, the practice, the staff and the threads hold.
    const pool = ['480', '520', '602', '623'].flatMap((a) => Array.from({ length: 100 }, (_, n) => `+1${a}55501${String(n).padStart(2, '0')}`));
    const held = new Set<string>([ctx.profile.phone, ...mock.flatMap((p) => (p.phone === null ? [] : [p.phone]))]);
    expect(ctx.freeNumbers).toEqual(pool.filter((n) => !held.has(n)));
    expect(ctx.freeNumbers.length).toBeGreaterThan(10);
    for (const n of ctx.freeNumbers) expect(n).toMatch(/^\+1(480|520|602|623)55501\d\d$/);
    expect(ctx.freeNumbers).toEqual([...ctx.freeNumbers].sort());

    // A number a thread already holds is no longer free, and is taken as `channel:address`.
    const used = ctx.freeNumbers[0] as string;
    openPatientConversation(r.deps.db, { channel: 'sms', address: used }, { kind: 'system' });
    openPatientConversation(r.deps.db, { channel: 'voice', address: ctx.freeNumbers[1] as string }, { kind: 'system' });
    const again = await buildHistoryContext(r.deps, { seed: SEED, anchor: ANCHOR, days: 91 });
    expect(again.takenAddresses.has(`sms:${used}`)).toBe(true);
    expect(again.freeNumbers).toEqual(ctx.freeNumbers.slice(2));
    expect(ctx.takenAddresses.size).toBe(0);
  });

  it('a channel is off for a patient whose contact flag is off or whose address opted out', async () => {
    const r = await rig();
    const { db } = r.deps;
    const both = db
      .prepare('SELECT id, phone, email FROM crm_patients WHERE phone IS NOT NULL AND email IS NOT NULL AND contact_sms = 1 AND contact_email = 1 ORDER BY id LIMIT 4')
      .all() as { id: string; phone: string; email: string }[];
    expect(both.length).toBe(4);
    const [smsOff, optedOut, emailOff, control] = both as [(typeof both)[number], (typeof both)[number], (typeof both)[number], (typeof both)[number]];
    db.prepare('UPDATE crm_patients SET contact_sms = 0 WHERE id = ?').run(smsOff.id);
    db.prepare("INSERT INTO channel_opt_outs (channel, address, opted_out_at) VALUES ('sms', ?, '2026-10-01T17:00:00.000Z')").run(optedOut.phone);
    db.prepare('UPDATE crm_patients SET contact_email = 0 WHERE id = ?').run(emailOff.id);
    // A freed number that opted out on another channel is not free either, whatever the channel
    const ctx0 = await buildHistoryContext(r.deps, { seed: SEED, anchor: ANCHOR, days: 28 });
    const freed = ctx0.freeNumbers[0] as string;
    db.prepare("INSERT INTO channel_opt_outs (channel, address, opted_out_at) VALUES ('whatsapp', ?, '2026-10-01T17:00:00.000Z')").run(freed);

    const ctx = await buildHistoryContext(r.deps, { seed: SEED, anchor: ANCHOR, days: 28 });
    const of = (id: string): (typeof ctx.patients)[number] => ctx.patients.find((p) => p.id === id) as (typeof ctx.patients)[number];
    // the flag is off: that channel only, and the address stays for calls
    expect(of(smsOff.id).contact).toEqual({ sms: false, email: true });
    expect(of(smsOff.id).phone).toBe(smsOff.phone);
    // an opt-out row on the address: that channel only
    expect(of(optedOut.id).contact).toEqual({ sms: false, email: true });
    expect(of(optedOut.id).phone).toBe(optedOut.phone);
    expect(of(emailOff.id).contact).toEqual({ sms: true, email: false });
    expect(of(emailOff.id).email).toBe(emailOff.email.toLowerCase());
    expect(of(control.id).contact).toEqual({ sms: true, email: true });
    // a patient with no address on a channel cannot be reached on it
    const noPhone = ctx.patients.find((p) => p.phone === null);
    if (noPhone) expect(noPhone.contact.sms).toBe(false);
    expect(ctx.freeNumbers).not.toContain(freed);
    expect(ctx.freeNumbers.length).toBe(ctx0.freeNumbers.length - 1);
  });

  it('holds the teams with their staff, the enabled scenarios and the workflows', async () => {
    const r = await rig();
    const ctx = await buildHistoryContext(r.deps, { seed: SEED, anchor: ANCHOR, days: 28 });
    expect(ctx.from).toBe('2026-10-13');
    expect(ctx.to).toBe('2026-11-09');
    expect(ctx.teams.map((t) => t.key).sort()).toEqual(['billing', 'clinical', 'front_office']);
    expect(ctx.teams.find((t) => t.key === 'billing')?.staff_ids).toEqual(r.staff);
    expect(ctx.scenarios.length).toBeGreaterThanOrEqual(15);
    for (const s of ctx.scenarios) {
      expect(['auto', 'draft', 'human']).toContain(s.policy);
      if (s.team_key !== null) expect(ctx.teams.map((t) => t.key)).toContain(s.team_key);
    }
    const kinds = new Set(ctx.workflows.map((w) => w.kind));
    for (const k of ['recall', 'treatment', 'balance', 'reactivation', 'no_show', 'review']) expect(kinds, k).toContain(k);
    for (const w of ctx.workflows) expect(w.version).toBeGreaterThanOrEqual(1);
    expect(ctx.profile.hours.mon).not.toBeNull();
  });

  it('refuses with a code: an empty mirror, or no pms connector', async () => {
    const empty = await rig({ sync: false });
    await expect(buildHistoryContext(empty.deps, { seed: SEED, anchor: ANCHOR, days: 91 })).rejects.toMatchObject({ code: 'mirror_empty' });
    const synced = await rig();
    synced.deps.connectors = { ...synced.deps.connectors, forRole: () => null };
    const err = await buildHistoryContext(synced.deps, { seed: SEED, anchor: ANCHOR, days: 91 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HistoryContextError);
    expect((err as HistoryContextError).code).toBe('no_pms');
  });
});

// The growth reads (FD-102): what the website, ads, reputation, content and social parts plan from. The rig is the growth
// one: the mocks for ads, reviews, social and visibility beside Dentrix, with the boot's own seeds and syncs done.
describe('the growth context', () => {
  let growth: HistoryRig;
  beforeAll(async () => {
    growth = await openHistoryRig({ growth: true });
  }, 90_000);
  afterAll(async () => {
    await growth.close();
  });

  it("the growth reads: pages, forms, campaigns with each day's spend, low reviews with a named patient, social accounts and standing bookings", async () => {
    const f = growth.fresh();
    try {
      const { db } = f.deps;
      // A form switched off is not read
      db.prepare("UPDATE site_forms SET enabled = 0 WHERE key = 'records-request'").run();
      const ctx = await buildHistoryContext(f.deps, { seed: SEED, anchor: ANCHOR, days: 91 });
      const g = ctx.growth as NonNullable<typeof ctx.growth>;
      expect(g).toBeDefined();

      // Pages: the seven the site seeds, published, in nav order, each with a positive weight and the home page the heaviest
      expect(g.pages.map((p) => p.path)).toEqual(['/', '/new-patients', '/emergency', '/invisalign', '/insurance', '/team', '/contact']);
      for (const p of g.pages) expect(Number.isInteger(p.weight) && p.weight > 0, p.path).toBe(true);
      expect(Math.max(...g.pages.map((p) => p.weight))).toBe(g.pages[0]?.weight);

      // Forms: the enabled ones, with the reply and the team that answers
      expect(g.forms.map((x) => x.key)).toEqual(['new-patient', 'contact', 'invisalign', 'insurance-check']);
      expect(g.forms.map((x) => [x.reply, x.team_key])).toEqual([['assistant', 'front_office'], ['assistant', 'front_office'], ['assistant', 'front_office'], ['team', 'billing']]);
      for (const x of g.forms) expect(x.first_text.length, x.key).toBeGreaterThan(20);

      // Campaigns: the mock's seven, each with our code and the utm and landing page its final_url carries
      const connectorId = db.prepare("SELECT id FROM integrations WHERE kind = 'connector' AND role = 'ads'").pluck().get() as number;
      const ads = g.ads as NonNullable<typeof g.ads>;
      expect(ads.connector_id).toBe(connectorId);
      const seeded = seedCampaigns(growth.mocks.env.MOCKS_SEED, TODAY, PRACTICE_TIME_ZONE);
      expect(ads.campaigns).toHaveLength(7);
      expect(ads.campaigns.map((c) => c.id)).toEqual(seeded.map((c) => c.id));
      for (const [i, c] of ads.campaigns.entries()) {
        const s = seeded[i] as (typeof seeded)[number];
        const url = new URL(s.final_url);
        expect({ platform: c.platform, type: c.type, code: c.code, utm_source: c.utm_source, utm_medium: c.utm_medium, path: c.path }).toEqual({
          platform: s.platform,
          type: s.type,
          code: url.searchParams.get('utm_campaign'),
          utm_source: url.searchParams.get('utm_source'),
          utm_medium: url.searchParams.get('utm_medium'),
          path: url.pathname,
        });
        expect(c.code).toMatch(/^mr_[a-z2-7]{10}$/);
      }
      // Each day's spend per campaign is the mock's own daily model, for every day of the window
      const rows = statsRows(growth.mocks.env.MOCKS_SEED, seeded, ctx.from, ctx.to, TODAY, PRACTICE_TIME_ZONE);
      const expected: Record<string, Record<string, number>> = {};
      for (const r of rows) (expected[r.date] ??= {})[r.campaign_id] = r.spend_cents;
      expect(Object.keys(ads.spend).sort()).toEqual(Object.keys(expected).sort());
      expect(Object.keys(ads.spend)).toHaveLength(91);
      expect(ads.spend).toEqual(expected);
      expect(ads.spend[ctx.from]).toBeDefined();
      expect(Object.values(ads.spend).some((d) => Object.values(d).some((c) => c > 0))).toBe(true);

      // Low reviews: rated 3 or less and posted in the window, newest first; the recent 2-star names a mirror patient
      const lowRows = db.prepare('SELECT id, author, rating, posted_at FROM reviews WHERE rating <= 3 ORDER BY posted_at DESC, id DESC').all() as { id: number; author: string; rating: number; posted_at: string }[];
      const inWindow = lowRows.filter((r) => localDay(r.posted_at) >= ctx.from && localDay(r.posted_at) <= ctx.to);
      expect(inWindow.length).toBeGreaterThan(0);
      expect(g.low_reviews.map((r) => r.id)).toEqual(inWindow.map((r) => r.id));
      for (const r of g.low_reviews) expect(r.rating).toBeLessThanOrEqual(3);
      const named = g.low_reviews.filter((r) => r.patient_id !== null);
      expect(named.length).toBeGreaterThan(0);
      for (const r of named) {
        const patient = db.prepare('SELECT first_name FROM crm_patients WHERE id = ?').get(r.patient_id) as { first_name: string } | undefined;
        const author = (inWindow.find((x) => x.id === r.id) as (typeof inWindow)[number]).author;
        expect(patient?.first_name, `review ${r.id}`).toBe(author.split(' ')[0]);
      }

      // Social accounts: the connector's, as the sync mirrored them
      const accounts = db.prepare('SELECT id, network, handle, connected, route_inbox FROM social_accounts ORDER BY id').all() as { id: string; network: string; handle: string; connected: number; route_inbox: number }[];
      expect(accounts.length).toBeGreaterThan(0);
      expect(g.social_accounts).toEqual(accounts.map((a) => ({ id: a.id, network: a.network, handle: a.handle, connected: a.connected === 1, route_inbox: a.route_inbox === 1 })));

      // Content automations with a source: the weekly tip needs none, the review post needs a 5-star review in the window
      const keys = g.automations.map((a) => a.key);
      expect(keys).toEqual(expect.arrayContaining(['weekly_tip', 'review_to_post']));
      expect(keys).not.toContain('blog_to_series');
      for (const a of g.automations) expect(a.sources, a.key).toBeGreaterThan(0);

      // Standing bookings: the history's own bookings that Dentrix holds scheduled, confirmed or completed
      const stands = new Set(
        growth.mocks.store
          .list<Appointment>('appointment')
          .filter((a) => ['scheduled', 'confirmed', 'completed'].includes(a.status))
          .map((a) => a.id),
      );
      const want = ctx.bookings.filter((b) => stands.has(b.appointment_id)).map((b) => b.appointment_id);
      expect([...g.standing].sort()).toEqual([...want].sort());
      expect(want.length).toBeGreaterThan(50);
      expect(want.length).toBeLessThan(ctx.bookings.length);
      expect(addDays(ctx.from, 90)).toBe(ctx.to);
    } finally {
      await f.cleanup();
    }
  });

  it('an ads read that fails leaves the ads empty and the history goes on', async () => {
    const logs = captureLogger();
    const f = growth.fresh({ log: logs });
    try {
      const real = f.deps.connectors;
      f.deps.connectors = {
        ...real,
        forRole<R extends ConnectorRole>(role: R): RoleClient<R> | null {
          const client = real.forRole(role);
          if (role !== 'ads' || !client) return client;
          return { call: async () => ({ ok: false, code: 'unavailable' }), listServerTools: (signal?: AbortSignal) => client.listServerTools(signal) } as unknown as RoleClient<R>;
        },
      };
      const ctx = await buildHistoryContext(f.deps, { seed: SEED, anchor: ANCHOR, days: 28 });
      // The ads are empty; every other read is whole
      expect(ctx.growth?.ads).toBeNull();
      expect(ctx.growth?.pages.length).toBe(7);
      expect(ctx.growth?.social_accounts.length).toBeGreaterThan(0);
      expect(ctx.bookings.length).toBeGreaterThan(30);
      // The class is logged, and nothing else of the read
      const line = logs.lines().find((l) => l.msg === 'demo history ads read failed') as Record<string, unknown>;
      expect(line).toBeDefined();
      expect(Object.keys(line).filter((k) => !['level', 'time', 'pid', 'hostname', 'msg', 'err_class'].includes(k))).toEqual([]);
      expect(line.err_class).toBe('unavailable');
      // The plan still comes out of it
      let planned = 0;
      for (let d = ctx.from; d <= ctx.to; d = addDays(d, 1)) planned += planDay(ctx, d).length;
      expect(planned).toBeGreaterThan(100);
    } finally {
      await f.cleanup();
    }
  });
});
