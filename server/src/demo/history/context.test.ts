import { afterEach, describe, expect, it } from 'vitest';
import { freezeClock, makeDeps, seedAgent, testEnv, type TestDeps } from '../../../test/helpers.js';
import type { RoleClient } from '../../connectors/client.js';
import type { ConnectorRegistry } from '../../connectors/registry.js';
import type { ConnectorRole } from '../../connectors/roles.js';
import { seedConnectorsFromEnv } from '../../connectors/seed.js';
import { openPatientConversation } from '../../conversations/core.js';
import { listTeams, setTeamMembers } from '../../conversations/teams.js';
import { runFullSync } from '../../crm/sync.js';
import { parseSettingsKey } from '../../integrations/crypto.js';
import type { Appointment, Patient } from '../../integrations/contracts/pms.js';
import { dentrixModule } from '../../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../../mocks/harness.js';
import { seedAtlanticSetup } from '../../seed/atlanticSetup.js';
import { seedWorkflows } from '../../workflows/store.js';
import { buildHistoryContext, HistoryContextError } from './context.js';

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
