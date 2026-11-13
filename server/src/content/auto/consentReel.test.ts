// FD-76's before-and-after reel over FD-7's mock Dentrix (its photo consents and the simulator's Sign photo consent) and
// the mirror synced by runFullSync. Patients are the mock's fictional ones, chosen by query, never by name; their cosmetic
// visits are rows this test writes into the mirror. The clock is Tuesday 2026-11-10 at 10:00 in Phoenix (17:00Z).
import { afterEach, describe, expect, it } from 'vitest';
import { addCrmPatient, buildTestApp, makeDeps, testEnv, TEST_SETTINGS_KEY, type TestApp, type TestDeps, type TmpDb } from '../../../test/helpers.js';
import { seedConnectorsFromEnv } from '../../connectors/seed.js';
import { runFullSync } from '../../crm/sync.js';
import type { Db } from '../../db/core.js';
import { parseSettingsKey } from '../../integrations/crypto.js';
import { setClockForTests } from '../../lib/clock.js';
import { dentrixModule } from '../../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../../mocks/harness.js';
import { simModule } from '../../mocks/sim/routes.js';
import { runAutomations } from '../automations.js';
import { getItem } from '../store.js';

const TUE = '2026-11-10T17:00:00.000Z';
const KEY = parseSettingsKey(TEST_SETTINGS_KEY);
let clockMs = Date.parse(TUE);
let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
  setClockForTests(null);
});

let apt = 0;
/** A visit in the mirror: completed, on `date`, with the CDT codes. */
function visit(db: Db, patientId: string, date: string, procedures: string[], status = 'completed'): void {
  apt += 1;
  db.prepare(
    `INSERT INTO crm_appointments (id, patient_id, provider_id, date, start, end, type, procedures, status, booked_by, pms_updated_at, synced_at)
     VALUES (?, ?, 'prov_t', ?, '09:00', '10:00', 'treatment', ?, ?, 'staff', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')`,
  ).run(`apt_t${apt}`, patientId, date, JSON.stringify(procedures), status);
}
function turnOn(db: Db, since: string): void {
  db.prepare("INSERT INTO content_automations (key, enabled, on_since) VALUES ('consent_reel', 1, ?) ON CONFLICT (key) DO UPDATE SET enabled = 1, on_since = excluded.on_since").run(since);
}

async function rig() {
  clockMs = Date.parse(TUE);
  setClockForTests(() => clockMs);
  const mocks = await startMocks({ modules: [dentrixModule, simModule] });
  cleanups.push(() => mocks.close());
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_DENTRIX_TOKEN: mocks.token('dentrix') });
  const t: TestApp = await buildTestApp({ env });
  cleanups.push(() => t.cleanup());
  seedConnectorsFromEnv(t.db, env, KEY);
  t.deps.connectors.reload?.();
  expect((await runFullSync(t.deps)).ok).toBe(true);
  const signedIds = (): Set<string> => new Set(mocks.store.list<{ title: string; patient_id: string }>('document').filter((d) => d.title === 'Photo and marketing consent').map((d) => d.patient_id));
  const signal = new AbortController().signal;
  return {
    t,
    db: t.db,
    deps: t.deps,
    /** the first `n` active mirror patients with no photo consent in the mock yet */
    unsigned(n: number): string[] {
      const taken = signedIds();
      return (t.db.prepare("SELECT id FROM crm_patients WHERE status = 'active' ORDER BY id").pluck().all() as string[]).filter((x) => !taken.has(x)).slice(0, n);
    },
    async sign(patientId: string): Promise<void> {
      const res = await fetch(`${mocks.url}/sim/api/patients/${patientId}/photo-consent`, { method: 'POST', headers: { authorization: `Bearer ${mocks.ctx.secret('MOCKS_SIMULATOR_TOKEN')}` } });
      expect(res.status).toBe(204);
    },
    at: (iso: string) => void (clockMs = Date.parse(iso)),
    run: (only?: string) => runAutomations(t.deps, new Date(clockMs), signal, only),
    reels: () => t.db.prepare("SELECT id FROM content_items WHERE source = 'consent_reel' ORDER BY id").pluck().all() as number[],
  };
}

describe('the before-and-after reel', () => {
  it('a cosmetic visit with consent on file makes one reel, once per patient', async () => {
    const r = await rig();
    const [a, b, c, d, e] = r.unsigned(5) as [string, string, string, string, string];
    // a: two cosmetic visits; b: one; c: a cleaning only; d: a cosmetic visit that was not completed; e: one before on_since.
    visit(r.db, a, '2026-11-03', ['D1110', 'D9972']);
    visit(r.db, a, '2026-11-06', ['D2962']);
    visit(r.db, b, '2026-11-05', ['D8090']);
    visit(r.db, c, '2026-11-04', ['D1110']);
    visit(r.db, d, '2026-11-04', ['D9975'], 'scheduled');
    visit(r.db, e, '2026-10-29', ['D9972']);
    for (const p of [a, b, c, d, e]) await r.sign(p);
    turnOn(r.db, '2026-11-01T17:00:00.000Z');

    // 05:30 on the 10th is before the day's 05:45: nothing yet, and the day is not used.
    r.at('2026-11-10T12:30:00.000Z');
    expect(await r.run()).toEqual({ consent_reel: 0 });
    r.at(TUE);
    expect(await r.run()).toEqual({ consent_reel: 2 });
    expect(r.reels()).toHaveLength(2);
    const items = r.reels().map((id) => getItem(r.db, id)!);
    expect(items.map((i) => i.featured?.patient_id).sort()).toEqual([a, b].sort());
    for (const item of items) {
      expect(item).toMatchObject({ type: 'video_script', channels: ['instagram', 'facebook'], source: 'consent_reel', source_label: 'Consent reel', ai: false, status: 'in_review', hits: [], featured: { consent: 'on_file' } });
    }
    expect(r.db.prepare("SELECT source_ref FROM content_automation_runs WHERE automation = 'consent_reel' ORDER BY source_ref").pluck().all()).toEqual([`reel:${a}`, `reel:${b}`].sort());

    // Once a practice day: a patient who signs later the same day waits for the next day's run.
    visit(r.db, c, '2026-11-09', ['D2962']);
    await r.sign(c);
    r.at('2026-11-10T22:00:00.000Z');
    expect(await r.run()).toEqual({ consent_reel: 0 });
    // The next day: c is made, a and b never again (once per patient, ever).
    r.at('2026-11-11T17:00:00.000Z');
    expect(await r.run()).toEqual({ consent_reel: 1 });
    expect(getItem(r.db, r.reels()[2]!)?.featured?.patient_id).toBe(c);
    r.at('2026-11-12T17:00:00.000Z');
    expect(await r.run()).toEqual({ consent_reel: 0 });
    visit(r.db, a, '2026-11-11', ['D9972']);
    r.at('2026-11-13T17:00:00.000Z');
    expect(await r.run()).toEqual({ consent_reel: 0 });
    expect(r.reels()).toHaveLength(3);
  });

  it('only visits in the last 90 days, from the practice date of on_since, count; Run now skips the day but not the claim', async () => {
    const r = await rig();
    const [inside, outside, early, before] = r.unsigned(4) as [string, string, string, string];
    // 2026-08-12 is 90 days before the 10th of November; the 11th of August is 91.
    visit(r.db, inside, '2026-08-12', ['D9972']);
    visit(r.db, outside, '2026-08-11', ['D9972']);
    visit(r.db, early, '2026-08-20', ['D9972']);
    visit(r.db, before, '2026-08-19', ['D9972']);
    for (const p of [inside, outside, early, before]) await r.sign(p);
    const featuredOf = (): (string | undefined)[] => r.reels().map((id) => getItem(r.db, id)?.featured?.patient_id).sort();
    // Switched on at 23:30 in Phoenix on the 20th of August (06:30Z on the 21st): that practice date is the 20th, so a
    // visit on the 20th counts and one on the 19th does not, though it is inside the 90 days.
    turnOn(r.db, '2026-08-21T06:30:00.000Z');
    expect(await r.run()).toEqual({ consent_reel: 1 });
    expect(featuredOf()).toEqual([early]);

    // Switched on earlier, the 19th and the 12th count and the 11th, 91 days back, does not. The same day, a later tick is
    // refused by the day's claim; Run now is not.
    turnOn(r.db, '2026-08-01T06:30:00.000Z');
    r.at('2026-11-10T22:00:00.000Z');
    expect(await r.run()).toEqual({ consent_reel: 0 });
    expect(await r.run('consent_reel')).toEqual({ consent_reel: 2 });
    expect(featuredOf()).toEqual([before, early, inside].sort());
    // Run now never makes a second reel for a patient who has one.
    expect(await r.run('consent_reel')).toEqual({ consent_reel: 0 });
    expect(r.reels()).toHaveLength(3);
  });

  it('without consent, none', async () => {
    const r = await rig();
    const [p] = r.unsigned(1) as [string];
    visit(r.db, p, '2026-11-05', ['D9972']);
    turnOn(r.db, '2026-11-01T17:00:00.000Z');
    // No consent on file: no reel and, with no claim taken, a later day's run may make one.
    expect(await r.run()).toEqual({ consent_reel: 0 });
    expect(r.reels()).toEqual([]);
    expect(r.db.prepare('SELECT COUNT(*) FROM content_automation_runs').pluck().get()).toBe(0);
    expect(r.db.prepare("SELECT last_error FROM content_automations WHERE key = 'consent_reel'").pluck().get()).toBeNull();
    await r.sign(p);
    r.at('2026-11-11T17:00:00.000Z');
    expect(await r.run()).toEqual({ consent_reel: 1 });
  });

  it('with no practice-system connector, none, last_error no_connector, and no claim', async () => {
    clockMs = Date.parse(TUE);
    setClockForTests(() => clockMs);
    const made: { deps: TestDeps; tmp: TmpDb } = makeDeps();
    cleanups.push(async () => {
      await made.deps.connectors.close();
      made.tmp.cleanup();
    });
    addCrmPatient(made.deps.db, { id: 'pat_r1', first_name: 'Quill' });
    visit(made.deps.db, 'pat_r1', '2026-11-05', ['D9972']);
    turnOn(made.deps.db, '2026-11-01T17:00:00.000Z');
    expect(await runAutomations(made.deps, new Date(clockMs), new AbortController().signal)).toEqual({ consent_reel: 0 });
    expect(made.deps.db.prepare("SELECT last_error FROM content_automations WHERE key = 'consent_reel'").pluck().get()).toBe('no_connector');
    expect(made.deps.db.prepare('SELECT COUNT(*) FROM content_automation_runs').pluck().get()).toBe(0);
    // The day was given back: a later tick that day, with a connector, is not locked out.
    expect(made.deps.db.prepare("SELECT COUNT(*) FROM workflow_daily WHERE key = 'content:consent_reel'").pluck().get()).toBe(0);
  });

  it('the script holds no name, procedure or date', async () => {
    const r = await rig();
    const [p] = r.unsigned(1) as [string];
    visit(r.db, p, '2026-11-03', ['D9972']);
    await r.sign(p);
    turnOn(r.db, '2026-11-01T17:00:00.000Z');
    expect(await r.run()).toEqual({ consent_reel: 1 });
    const item = getItem(r.db, r.reels()[0]!)!;
    // The fixed template, word for word.
    expect(item.title).toBe('Same smile, new confidence');
    expect(item.body).toBe("Hook: Same smile, new confidence.\n\nScene 1: Before\nScene 2: After\n\nOn-screen text: Ask us what's right for your smile.");
    expect(item.visual).toBe("Before-and-after photos of the smile, cropped to the teeth, from the practice's own library");
    expect(item).toMatchObject({ featured: { patient_id: p, consent: 'on_file' }, status: 'in_review', hits: [] });
    // The featured patient's name is on the item's featured block for staff only; the text never holds it, nor a procedure or date.
    const names = r.db.prepare('SELECT first_name, last_name FROM crm_patients WHERE id = ?').get(p) as { first_name: string; last_name: string };
    const text = [item.title, item.body, item.visual ?? ''].join('\n');
    for (const word of [names.first_name, names.last_name, 'D9972', 'bleaching', 'whitening', 'veneer', '2026-11-03', 'Nov 3', 'November', 'visit']) expect(text.toLowerCase(), word).not.toContain(word.toLowerCase());
    expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}|D\d{4}/);
  });
});
