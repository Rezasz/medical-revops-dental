// FD-76's runner over a real database (the automations themselves are tested in their own files): sources older than
// `on_since`, two runners at once, the state every item is left in, an error in one automation, the 60-second deadline,
// the claim, and the timed job's stop. Names are invented. The clock is Monday 2026-11-09 at 10:00 in Phoenix (17:00Z).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Worker } from 'node:worker_threads';
import { addCrmPatient, makeDeps, type TestDeps, type TmpDb } from '../../test/helpers.js';
import type { ContentInput } from '../contracts.js';
import { createTeam } from '../conversations/teams.js';
import type { Db } from '../db/core.js';
import { CONTENT_APPROVAL_SEED } from '../exceptions/approvals.js';
import { APP_JOBS } from '../jobs.js';
import { setClockForTests } from '../lib/clock.js';
import { getPracticeProfile, savePracticeProfile } from '../practice/profile.js';
import { storeReviewPage } from '../reputation/store.js';
import { seedWorkflows } from '../workflows/store.js';
import { CONTENT_AUTOMATIONS, runAutomations, startContentAutomations, type ContentAutomation } from './automations.js';
import { ContentError, createItem, deleteItem, getItem } from './store.js';

const MON = Date.parse('2026-11-09T17:00:00.000Z'); // 10:00 Monday in Phoenix
let clockMs = MON;
let made: { deps: TestDeps; tmp: TmpDb } | null = null;
afterEach(async () => {
  vi.useRealTimers();
  if (made) {
    await made.deps.connectors.close();
    made.tmp.cleanup();
  }
  made = null;
  setClockForTests(null);
});

function rig() {
  clockMs = MON;
  setClockForTests(() => clockMs);
  made = makeDeps();
  const { deps, tmp } = made;
  const signal = new AbortController().signal;
  const run = (only?: string, list?: readonly ContentAutomation[]) => runAutomations(deps, new Date(clockMs), signal, only, list);
  return { deps, db: deps.db, tmp, run };
}

/** An automation switched on at `since`, as the switch writes it (the switch itself is autoRoutes' to test). */
function turnOn(db: Db, key: string, since: string): void {
  db.prepare('INSERT INTO content_automations (key, enabled, on_since) VALUES (?, 1, ?) ON CONFLICT (key) DO UPDATE SET enabled = 1, on_since = excluded.on_since').run(key, since);
}
const stateOf = (db: Db, key: string) => db.prepare('SELECT * FROM content_automations WHERE key = ?').get(key) as { enabled: number; on_since: string | null; last_run_at: string | null; last_error: string | null; made_total: number };
const items = (db: Db) => db.prepare('SELECT id, source, source_ref, status, type, ai FROM content_items ORDER BY id').all() as { id: number; source: string; source_ref: string | null; status: string; type: string; ai: number }[];

const POST: ContentInput = { type: 'social_post', title: 'Smile season', body: 'A bright smile starts with a check-up. #smile #phoenix', visual: null, channels: ['instagram'], tags: [], featured_patient_id: null };
const stub = (key: string, run: ContentAutomation['run'], order = 100): ContentAutomation => ({ key, label: key, trigger: key, order, run });
/** An automation that makes one post per call through the claim, as the real ones do. */
const poster = (key: string, ref = 'ref:1', over: Partial<ContentInput> = {}): ContentAutomation =>
  stub(key, async (deps, ctx) => {
    const item = ctx.claim(ref, () => createItem(deps.db, { ...POST, ...over, source: 'tip', source_ref: ref, ai: false }, { kind: 'system' }));
    if (item) await ctx.submit(item);
    return ctx.made();
  });

describe('the content automations runner', () => {
  it('an automation makes nothing from sources older than on_since', async () => {
    const r = rig();
    const review = (id: string, at: string) => ({ id, seq: 1, platform: 'google' as const, author: 'Bram Okafor', rating: 5, body: 'The front desk made everyone feel welcome and at ease. The whole place is spotless, calm and bright.', posted_at: at, reply: null });
    storeReviewPage(r.db, [review('rv_old', '2026-11-09T16:59:00.000Z')], 2);
    // Both are switched on at 10:00 Monday: the review before it and this week's Monday 08:00 tip are older.
    turnOn(r.db, 'review_to_post', '2026-11-09T17:00:00.000Z');
    turnOn(r.db, 'weekly_tip', '2026-11-09T17:00:00.000Z');
    expect(await r.run()).toEqual({ review_to_post: 0, weekly_tip: 0 });
    expect(items(r.db)).toEqual([]);

    // A review that arrives after the switch-on makes its post; the week's tip is still older than on_since.
    clockMs = Date.parse('2026-11-09T17:45:00.000Z');
    storeReviewPage(r.db, [review('rv_new', '2026-11-09T17:30:00.000Z')], 3);
    expect(await r.run()).toEqual({ review_to_post: 1, weekly_tip: 0 });
    expect(items(r.db).map((i) => [i.source, i.source_ref])).toEqual([['review', String(r.db.prepare("SELECT id FROM reviews WHERE external_id = 'rv_new'").pluck().get())]]);

    // Next Monday at 08:30 is a source that began after the switch-on, so it makes its tip.
    clockMs = Date.parse('2026-11-16T15:30:00.000Z');
    expect(await r.run()).toEqual({ review_to_post: 0, weekly_tip: 1 });
    expect(items(r.db).map((i) => i.source)).toEqual(['review', 'tip']);
    expect(stateOf(r.db, 'weekly_tip')).toMatchObject({ made_total: 1, last_error: null, last_run_at: '2026-11-16T15:30:00.000Z' });
  });

  it('two runners at once make one item per source', async () => {
    const r = rig();
    // This Monday's tip is due and claimed by neither; each worker is its own thread on its own connection to the file.
    turnOn(r.db, 'weekly_tip', '2026-11-09T14:00:00.000Z');
    const start = new Int32Array(new SharedArrayBuffer(4));
    const workers = [0, 1].map(
      () =>
        new Worker(new URL('./automations.race.worker.mjs', import.meta.url), {
          execArgv: ['--experimental-transform-types', '--no-warnings'],
          workerData: { file: r.tmp.file, clock: MON, start: start.buffer },
        }),
    );
    const outcomes = workers.map(
      (w) =>
        new Promise<{ ok: boolean; made?: Record<string, number>; code?: string }>((resolve, reject) => {
          w.on('error', reject);
          w.on('message', (m: unknown) => {
            if (m !== 'ready') resolve(m as { ok: boolean; made?: Record<string, number>; code?: string });
          });
        }),
    );
    await Promise.all(workers.map((w) => new Promise((resolve) => w.once('message', resolve))));
    Atomics.store(start, 0, 1);
    Atomics.notify(start, 0);
    const results = await Promise.all(outcomes);

    expect(results.map((x) => x.ok)).toEqual([true, true]);
    // One made it and one made nothing, whichever won.
    expect(results.map((x) => x.made?.weekly_tip).sort()).toEqual([0, 1]);
    expect(items(r.db)).toHaveLength(1);
    expect(items(r.db)[0]).toMatchObject({ source: 'tip', source_ref: '2026-W46', status: 'in_review' });
    expect(r.db.prepare('SELECT automation, source_ref FROM content_automation_runs').all()).toEqual([{ automation: 'weekly_tip', source_ref: 'week:2026-W46' }]);
    expect(stateOf(r.db, 'weekly_tip').made_total).toBe(1);
  });

  it('every item is in_review with an approval item, or needs_consent; none is approved, scheduled or published', async () => {
    const r = rig();
    savePracticeProfile(r.db, { ...getPracticeProfile(r.db), holidays: ['2026-11-13'] });
    // The install's Content approval workflow: each item sent for approval opens an approval item.
    createTeam(r.db, { key: 'front_office', name: 'Front Office' });
    seedWorkflows(r.db, 'atlantic', [CONTENT_APPROVAL_SEED]);
    storeReviewPage(r.db, [{ id: 'rv_1', seq: 1, platform: 'google', author: 'Bram Okafor', rating: 5, body: 'The front desk made everyone feel welcome and at ease. The whole place is spotless, calm and bright.', posted_at: '2026-11-09T17:30:00.000Z', reply: null }], 2);
    addCrmPatient(r.db, { id: 'pat_f1', first_name: 'Quill' });
    // With no practice-system connector a featured patient's consent is not on file: the item waits in needs consent.
    const featured = stub('featured', async (deps, ctx) => {
      const item = ctx.claim('patient:1', () => createItem(deps.db, { ...POST, featured_patient_id: 'pat_f1', source: 'consent_reel', source_ref: 'pat_f1', ai: false }, { kind: 'system' }));
      if (item) await ctx.submit(item);
      return ctx.made();
    });
    const list = [...CONTENT_AUTOMATIONS, featured];
    for (const a of list) turnOn(r.db, a.key, '2026-11-09T14:00:00.000Z');
    clockMs = Date.parse('2026-11-09T17:45:00.000Z');
    const out = await r.run(undefined, list);
    expect(out).toMatchObject({ review_to_post: 1, weekly_tip: 1, closure_notice: 1, featured: 1 });

    const rows = items(r.db);
    expect(rows.map((i) => [i.source, i.status]).sort()).toEqual([['closure', 'in_review'], ['consent_reel', 'needs_consent'], ['review', 'in_review'], ['tip', 'in_review']]);
    for (const i of rows.filter((x) => x.status === 'in_review')) {
      expect(getItem(r.db, i.id)?.approval_id, `item ${i.id}`).not.toBeNull();
      expect(r.db.prepare("SELECT COUNT(*) FROM audit_log WHERE action = 'content.submit' AND target_id = ?").pluck().get(String(i.id)), `item ${i.id}`).toBe(1);
    }
    expect(getItem(r.db, rows.find((i) => i.status === 'needs_consent')!.id)?.approval_id).toBeNull();
    expect(rows.some((i) => ['approved', 'scheduled', 'published'].includes(i.status))).toBe(false);
    expect(r.db.prepare("SELECT COUNT(*) FROM audit_log WHERE action IN ('content.approve', 'content.schedule', 'content.mark_published')").pluck().get()).toBe(0);
  });

  it('an error in one automation records its code and the others still run', async () => {
    const r = rig();
    const list = [
      stub('first', async () => {
        throw new Error('boom: a name and a number must not be logged');
      }, 1),
      stub('second', async (deps, ctx) => {
        const item = ctx.claim('x', () => createItem(deps.db, { ...POST, source: 'tip', source_ref: 'x', ai: false }, { kind: 'system' }));
        if (item) await ctx.submit(item);
        return ctx.made();
      }, 2),
      stub('third', async (deps, ctx) => {
        ctx.note('no_model');
        return 0;
      }, 3),
    ];
    for (const a of list) turnOn(r.db, a.key, '2026-11-09T14:00:00.000Z');
    expect(await r.run(undefined, list)).toEqual({ first: 0, second: 1, third: 0 });
    expect(stateOf(r.db, 'first')).toMatchObject({ last_error: 'failed', made_total: 0, last_run_at: '2026-11-09T17:00:00.000Z' });
    expect(stateOf(r.db, 'second')).toMatchObject({ last_error: null, made_total: 1 });
    expect(stateOf(r.db, 'third')).toMatchObject({ last_error: 'no_model', made_total: 0 });

    // A later run that ends without an error clears the code. An automation that is off does not run.
    const fixed = [stub('first', async () => 0, 1), list[1]!, stub('third', async () => 0, 3)];
    r.db.prepare("UPDATE content_automations SET enabled = 0 WHERE key = 'third'").run();
    clockMs += 60_000;
    expect(await r.run(undefined, fixed)).toEqual({ first: 0, second: 0 });
    expect(stateOf(r.db, 'first').last_error).toBeNull();
    expect(stateOf(r.db, 'third').last_error).toBe('no_model');
    // Only one asked for, and only when it is on (Run now's path).
    expect(await r.run('second', fixed)).toEqual({ second: 0 });
    expect(await r.run('third', fixed)).toEqual({});
  });

  it('a run past its 60-second deadline is aborted and recorded as timeout', async () => {
    const r = rig();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let aborted = false;
    const slow = stub('slow', (_d, _c, signal) => new Promise((resolve) => signal.addEventListener('abort', () => { aborted = true; resolve(0); })));
    turnOn(r.db, 'slow', '2026-11-09T14:00:00.000Z');
    const pending = r.run(undefined, [slow]);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toEqual({ slow: 0 });
    expect(aborted).toBe(true);
    expect(stateOf(r.db, 'slow').last_error).toBe('timeout');
  });

  it('a source is claimed once, a claim of nothing is kept, and deleting the draft keeps the claim', async () => {
    const r = rig();
    const seen: (string | null)[] = [];
    const a = stub('claims', async (deps, ctx) => {
      const make = (): ReturnType<typeof createItem> => createItem(deps.db, { ...POST, source: 'tip', source_ref: 'one', ai: false }, { kind: 'system' });
      seen.push(ctx.claim('one', make)?.title ?? null, ctx.claim('one', make)?.title ?? null);
      // A source claimed with nothing made: the claim stays, so the model is never asked for it again.
      seen.push(ctx.claim('none', () => null)?.title ?? null);
      seen.push(String(ctx.claimed('none')), String(ctx.claimed('one')), String(ctx.claimed('other')));
      // A make that throws leaves no claim and no item behind.
      expect(() => ctx.claim('bad', () => { throw new ContentError('content_full', 409); })).toThrow(ContentError);
      seen.push(String(ctx.claimed('bad')));
      return ctx.made();
    });
    turnOn(r.db, 'claims', '2026-11-09T14:00:00.000Z');
    expect(await r.run(undefined, [a])).toEqual({ claims: 1 });
    expect(seen).toEqual(['Smile season', null, null, 'true', 'true', 'false', 'false']);
    const item = items(r.db)[0]!;
    expect(r.db.prepare('SELECT source_ref, item_id FROM content_automation_runs ORDER BY source_ref').all()).toEqual([
      { source_ref: 'none', item_id: null },
      { source_ref: 'one', item_id: item.id },
    ]);
    // Staff delete the draft: it goes, the claim stays, and a later run makes nothing for that source.
    deleteItem(r.db, item.id, { kind: 'system' });
    expect(r.db.prepare("SELECT item_id FROM content_automation_runs WHERE source_ref = 'one'").pluck().get()).toBeNull();
    clockMs += 60_000;
    expect(await r.run(undefined, [a])).toEqual({ claims: 0 });
    expect(items(r.db)).toEqual([]);
  });
});

describe('the content automations job', () => {
  it('is one of the app\'s timed jobs, started with the rest', () => {
    expect(APP_JOBS).toContain(startContentAutomations);
  });

  it('stop() waits for a run in flight, and no tick follows', async () => {
    const r = rig();
    let starts = 0;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    let sawAbort = false;
    const slow = stub('slow', async (_d, _c, signal) => {
      starts += 1;
      signal.addEventListener('abort', () => (sawAbort = true));
      await gate;
      return 0;
    });
    turnOn(r.db, 'slow', '2026-11-09T14:00:00.000Z');
    const job = startContentAutomations(r.deps, 5, [slow]);
    for (let i = 0; i < 200 && starts === 0; i++) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(starts).toBe(1);
    // Ticks during the run join it: no second run starts.
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(starts).toBe(1);

    let stopped = false;
    const stopping = job.stop().then(() => (stopped = true));
    await new Promise((resolve) => setTimeout(resolve, 40));
    // stop() aborted the run and is still waiting for it.
    expect(sawAbort).toBe(true);
    expect(stopped).toBe(false);
    release();
    await stopping;
    expect(stopped).toBe(true);
    // No tick follows, and the database is free to close.
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(starts).toBe(1);
  });
});
