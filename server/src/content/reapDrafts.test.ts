// FD-145's content reaper over a real database: an automation's draft that a dead process made and never submitted
// goes through FD-75's submitItem at the job's first round, consent read from FD-7's mock Dentrix as publish.test.ts'
// rig does. "A dead process" is a draft and its claim written into the database before the job starts. Names and posts
// are invented. The clock is Tuesday 2026-11-10 at 10:00 in Phoenix (17:00Z).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeDeps, seedAgent, testEnv, TEST_SETTINGS_KEY, type TestDeps } from '../../test/helpers.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import type { ContentInput } from '../contracts.js';
import { createTeam } from '../conversations/teams.js';
import { runFullSync } from '../crm/sync.js';
import { CONTENT_APPROVAL_SEED } from '../exceptions/approvals.js';
import type { PatientDocument } from '../integrations/contracts/pms.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { setClockForTests } from '../lib/clock.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { startMocks } from '../mocks/harness.js';
import { seedWorkflows } from '../workflows/store.js';
import { startContentAutomations, type ContentAutomation } from './automations.js';
import { createItem, getItem, updateItem } from './store.js';

const T0 = Date.parse('2026-11-10T17:00:00.000Z');
const KEY = parseSettingsKey(TEST_SETTINGS_KEY);
const POST: ContentInput = { type: 'social_post', title: 'Floss first', body: 'Floss before you brush: a small habit our hygiene team loves.', visual: null, channels: ['instagram'], tags: [], featured_patient_id: null };

let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
  setClockForTests(null);
});

async function rig(opts: { dentrix?: boolean } = {}) {
  setClockForTests(() => T0);
  let env = testEnv();
  if (opts.dentrix) {
    const mocks = await startMocks({ modules: [dentrixModule] });
    cleanups.push(() => mocks.close());
    env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_DENTRIX_TOKEN: mocks.token('dentrix') });
    const made = makeDeps({ env });
    cleanups.push(async () => {
      await made.deps.connectors.close();
      made.tmp.cleanup();
    });
    seedConnectorsFromEnv(made.deps.db, env, KEY);
    expect((await runFullSync(made.deps)).ok).toBe(true);
    return { deps: made.deps, db: made.deps.db, mocks };
  }
  const made = makeDeps({ env });
  cleanups.push(async () => {
    await made.deps.connectors.close();
    made.tmp.cleanup();
  });
  return { deps: made.deps, db: made.deps.db, mocks: null };
}

/** An automation's draft and its claim, as the claim's transaction writes them: the submit never happened. */
function orphan(deps: TestDeps, ref: string, over: Partial<ContentInput> = {}): number {
  const id = createItem(deps.db, { ...POST, ...over, source: 'tip', source_ref: ref, ai: false }, { kind: 'system' }).id;
  deps.db.prepare("INSERT INTO content_automation_runs (automation, source_ref, item_id, created_at) VALUES ('weekly_tip', ?, ?, ?)").run(`week:${ref}`, id, new Date(T0).toISOString());
  return id;
}

/** Starts the job with one marker automation, and answers once its first round has reached the automations. */
function startJob(deps: TestDeps): { job: { stop(): Promise<void> }; firstRound: Promise<void> } {
  let reached: () => void = () => {};
  const firstRound = new Promise<void>((resolve) => (reached = resolve));
  const marker: ContentAutomation = { key: 'marker', label: 'marker', trigger: 'marker', order: 1, run: async () => (reached(), 0) };
  deps.db.prepare("INSERT INTO content_automations (key, enabled, on_since) VALUES ('marker', 1, ?)").run(new Date(T0).toISOString());
  const job = startContentAutomations(deps, 20, [marker]);
  cleanups.push(() => job.stop());
  return { job, firstRound };
}

const status = (deps: TestDeps, id: number): string | undefined => getItem(deps.db, id)?.status;
const audits = (deps: TestDeps, action: string, id: number) =>
  deps.db.prepare('SELECT actor_kind, detail FROM audit_log WHERE action = ? AND target_id = ? ORDER BY id').all(action, String(id)) as { actor_kind: string; detail: string }[];

/** A mirror patient with a signed photo consent in the mock (signed: true), or with none. */
function patientOf(r: Awaited<ReturnType<typeof rig>>, signed: boolean): string {
  const has = new Set(r.mocks!.store.list<PatientDocument>('document').filter((d) => d.title === 'Photo and marketing consent').map((d) => d.patient_id));
  const free = (r.db.prepare("SELECT id FROM crm_patients WHERE status = 'active' ORDER BY id").pluck().all() as string[]).filter((p) => !has.has(p));
  const patient = free[signed ? 0 : 1]!;
  if (signed) r.mocks!.store.put<PatientDocument>('document', 'doc_fd145', { id: 'doc_fd145', patient_id: patient, kind: 'consent', title: 'Photo and marketing consent', created_on: '2026-11-01' });
  return patient;
}

describe('the content reaper (FD-145)', () => {
  it("an automation's draft a dead process left unsubmitted goes to review at the first round", async () => {
    const r = await rig({ dentrix: true });
    createTeam(r.db, { key: 'front_office', name: 'Front Office' });
    seedWorkflows(r.db, 'atlantic', [CONTENT_APPROVAL_SEED]);
    const patient = patientOf(r, true);
    const plain = orphan(r.deps, '2026-W45');
    const featured = orphan(r.deps, '2026-W46', { featured_patient_id: patient });
    const info = vi.spyOn(r.deps.log, 'info');
    const { job, firstRound } = startJob(r.deps);
    // Nothing at start: Dentrix is reached at the first round, once the app is up.
    expect([status(r.deps, plain), status(r.deps, featured)]).toEqual(['drafting', 'drafting']);
    await firstRound;
    await job.stop();
    for (const id of [plain, featured]) {
      expect(status(r.deps, id), `item ${id}`).toBe('in_review');
      expect(getItem(r.db, id)?.approval_id, `item ${id}`).not.toBeNull();
      expect(audits(r.deps, 'content.submit', id), `item ${id}`).toEqual([{ actor_kind: 'system', detail: JSON.stringify({ item: id, status: 'in_review' }) }]);
    }
    expect(audits(r.deps, 'content.consent_check', featured)).toEqual([{ actor_kind: 'system', detail: JSON.stringify({ item: featured, patient, result: 'on_file' }) }]);
    expect(info).toHaveBeenCalledWith({ count: 2, submitted: 2, items: [plain, featured] }, 'content orphan drafts submitted');
  });

  it('a reaped draft with a featured patient whose consent is not on file goes to needs consent', async () => {
    const r = await rig({ dentrix: true });
    const patient = patientOf(r, false);
    const id = orphan(r.deps, '2026-W46', { featured_patient_id: patient });
    const { job, firstRound } = startJob(r.deps);
    await firstRound;
    await job.stop();
    const item = getItem(r.db, id)!;
    expect([item.status, item.approval_id]).toEqual(['needs_consent', null]);
    expect(audits(r.deps, 'content.consent_check', id)).toEqual([{ actor_kind: 'system', detail: JSON.stringify({ item: id, patient, result: 'needed' }) }]);
    expect(audits(r.deps, 'content.submit', id)).toEqual([{ actor_kind: 'system', detail: JSON.stringify({ item: id, status: 'needs_consent' }) }]);
  });

  it('the reaper never submits a draft a person made or edited, or one made after the start', async () => {
    const r = await rig();
    const staff = { kind: 'staff' as const, id: seedAgent(r.db, { first_name: 'Wren', last_name: 'Tallis' }).id };
    const edit = (id: number) => {
      const cur = getItem(r.db, id)!;
      updateItem(r.db, id, { type: cur.type, title: cur.title, body: 'Edited by a person: floss, then brush.', visual: cur.visual, channels: cur.channels, tags: cur.tags, featured_patient_id: null, version: cur.version }, staff);
    };
    const control = orphan(r.deps, '2026-W40');
    const personal = createItem(r.db, { ...POST, source: 'manual', source_ref: null, ai: false }, staff).id;
    const editedBefore = orphan(r.deps, '2026-W41');
    edit(editedBefore);
    const editedAfter = orphan(r.deps, '2026-W42');
    const { job, firstRound } = startJob(r.deps);
    // After the start, before the first round: a person edits a draft the reaper took, and a round of this process
    // (here, its claim written as the claim writes it) makes a new one.
    edit(editedAfter);
    const later = orphan(r.deps, '2026-W43');
    await firstRound;
    await job.stop();
    expect(status(r.deps, control)).toBe('in_review');
    for (const id of [personal, editedBefore, editedAfter, later]) {
      expect(status(r.deps, id), `item ${id}`).toBe('drafting');
      expect(audits(r.deps, 'content.submit', id), `item ${id}`).toEqual([]);
    }
  });

  it('an orphan draft the content check refuses stays drafting at version 1 with one warning, and the round goes on', async () => {
    const r = await rig();
    // As the first title seeds them: without the approval workflow the clean draft's submit logs its own warning.
    createTeam(r.db, { key: 'front_office', name: 'Front Office' });
    seedWorkflows(r.db, 'atlantic', [CONTENT_APPROVAL_SEED]);
    // A price is a content-check hit (routes.test.ts refuses it content_unsafe). Ids run in order, so the refusal comes first.
    const refused = orphan(r.deps, '2026-W44', { title: 'Cleaning special', body: 'Cleanings from $49. #smile' });
    const clean = orphan(r.deps, '2026-W45');
    const warn = vi.spyOn(r.deps.log, 'warn');
    const info = vi.spyOn(r.deps.log, 'info');
    const error = vi.spyOn(r.deps.log, 'error');
    const { job, firstRound } = startJob(r.deps);
    await firstRound;
    await job.stop();
    const left = getItem(r.db, refused)!;
    expect([left.status, left.version, left.approval_id]).toEqual(['drafting', 1, null]);
    expect(audits(r.deps, 'content.submit', refused)).toEqual([]);
    // The round went on to the clean draft after the refusal.
    expect(status(r.deps, clean)).toBe('in_review');
    expect(audits(r.deps, 'content.submit', clean)).toEqual([{ actor_kind: 'system', detail: JSON.stringify({ item: clean, status: 'in_review' }) }]);
    expect(warn.mock.calls).toEqual([[{ item: refused, code: 'content_unsafe' }, 'content orphan draft not submitted']]);
    expect(info).toHaveBeenCalledWith({ count: 2, submitted: 1, items: [refused, clean] }, 'content orphan drafts submitted');
    expect(error.mock.calls.filter((c) => c[1] === 'content orphan drafts failed')).toEqual([]);
    // Logs carry ids and codes only: not the refused draft's price, words or title.
    const logged = JSON.stringify([...warn.mock.calls, ...info.mock.calls, ...error.mock.calls]);
    for (const leak of ['$49', 'Cleanings', 'Cleaning special']) expect(logged).not.toContain(leak);
  });
});
