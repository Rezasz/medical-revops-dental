// FD-75's store: the status table, edits that send an item back, and the two races (two approvals; an edit and an
// approval), each in two worker threads on one database file. Real database, frozen clock, invented names.
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import { freezeClock, makeDeps, seedAgent, type TestDeps } from '../../test/helpers.js';
import type { ContentInput, ContentStatus } from '../contracts.js';
import { getConversation, listEvents } from '../conversations/core.js';
import { createTeam } from '../conversations/teams.js';
import { CONTENT_APPROVAL_SEED } from '../exceptions/approvals.js';
import { getCheck } from '../exceptions/store.js';
import { seedWorkflows } from '../workflows/store.js';
import { approveContent } from './approval.js';
import { ContentError, createItem, deleteItem, getItem, submitItem, transition, updateItem } from './store.js';

const T0 = '2026-11-10T17:00:00.000Z';
let restore: (() => void) | null = null;
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
  restore?.();
  restore = null;
});

const POST: ContentInput = {
  type: 'social_post',
  title: 'Five habits for a brighter smile',
  body: 'Brush twice a day, floss, drink water, limit sugary snacks and visit twice a year. #smile #dentist #phoenix',
  visual: 'A toothbrush and a glass of water on a sunny counter',
  channels: ['instagram', 'facebook'],
  tags: ['seo'],
  featured_patient_id: null,
};

function rig(): { deps: TestDeps; staff: { kind: 'staff'; id: number }; other: { kind: 'staff'; id: number } } {
  restore = freezeClock(T0);
  const { deps, tmp } = makeDeps();
  cleanups.push(() => tmp.cleanup());
  createTeam(deps.db, { key: 'front_office', name: 'Front Office' });
  seedWorkflows(deps.db, 'atlantic', [CONTENT_APPROVAL_SEED]);
  const a = seedAgent(deps.db, { first_name: 'Odo', last_name: 'Quarry' });
  const b = seedAgent(deps.db, { first_name: 'Vela', last_name: 'Strand' });
  return { deps, staff: { kind: 'staff', id: a.id }, other: { kind: 'staff', id: b.id } };
}

const codeOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return e instanceof ContentError ? e.code : `threw ${String(e)}`;
  }
  return 'ok';
};

describe('the content store', () => {
  it('every transition in the table, and nothing else', () => {
    const { deps, staff } = rig();
    const { db } = deps;
    // The contract's table, written out here (not read from the module).
    const TABLE = [
      'drafting>in_review',
      'drafting>needs_consent',
      'needs_consent>in_review',
      'in_review>approved',
      'in_review>drafting',
      'approved>scheduled',
      'scheduled>approved',
      'approved>published',
      'scheduled>published',
      'approved>needs_consent',
      'scheduled>needs_consent',
      // FD-77 (PM decision 4): a hit found at publish time sends an approved or scheduled item back to drafting.
      'approved>drafting',
      'scheduled>drafting',
    ];
    const STATUSES: ContentStatus[] = ['drafting', 'needs_consent', 'in_review', 'approved', 'scheduled', 'published'];
    const PATH: Record<ContentStatus, ContentStatus[]> = {
      drafting: [],
      needs_consent: ['needs_consent'],
      in_review: ['in_review'],
      approved: ['in_review', 'approved'],
      scheduled: ['in_review', 'approved', 'scheduled'],
      published: ['in_review', 'approved', 'published'],
    };
    const at = (from: ContentStatus): number => {
      const id = createItem(db, { ...POST, source: 'manual', source_ref: null, ai: false }, staff).id;
      let cur: ContentStatus = 'drafting';
      for (const next of PATH[from]) {
        transition(db, id, [cur], next, {}, staff);
        cur = next;
      }
      return id;
    };
    for (const from of STATUSES) {
      for (const to of STATUSES) {
        const id = at(from);
        const before = getItem(db, id)!;
        const got = codeOf(() => transition(db, id, [from], to, {}, staff));
        const after = getItem(db, id)!;
        if (TABLE.includes(`${from}>${to}`)) {
          expect(got, `${from} → ${to}`).toBe('ok');
          expect([after.status, after.version], `${from} → ${to}`).toEqual([to, before.version + 1]);
        } else {
          expect(got, `${from} → ${to}`).toBe('bad_status');
          expect([after.status, after.version], `${from} → ${to}`).toEqual([from, before.version]);
        }
      }
    }
    // A status the caller did not name is refused too, even when the move itself is in the table.
    const drafting = at('drafting');
    expect(codeOf(() => transition(db, drafting, ['needs_consent'], 'in_review', {}, staff))).toBe('bad_status');

    // A published item is read-only; delete works only in drafting and needs consent.
    expect(codeOf(() => updateItem(db, at('published'), POST, staff))).toBe('bad_status');
    for (const s of STATUSES) expect(codeOf(() => deleteItem(db, at(s), staff)), `delete in ${s}`).toBe(s === 'drafting' || s === 'needs_consent' ? 'ok' : 'bad_status');
  });

  it('an edit in review declines its item and returns it to drafting', async () => {
    const { deps, staff } = rig();
    const { db } = deps;
    const item = createItem(db, { ...POST, source: 'manual', source_ref: null, ai: false }, staff);
    const inReview = await submitItem(deps, item.id, staff, AbortSignal.timeout(5000));
    expect(inReview.status).toBe('in_review');
    const approvalId = inReview.approval_id!;
    expect(getConversation(db, approvalId)?.status).not.toBe('resolved');

    const edited = updateItem(db, item.id, { ...POST, body: `${POST.body} See you soon!`, version: inReview.version }, staff);
    expect(edited).toMatchObject({ status: 'drafting', version: inReview.version + 1, approval_id: null });
    expect(getConversation(db, approvalId)?.status).toBe('resolved');
    expect(listEvents(db, approvalId).filter((e) => e.type === 'exception').map((e) => e.detail)).toContainEqual({ check: 'content_approval', outcome: 'edited' });
    expect(getCheck(db, 'content_approval', `content:${item.id}`)?.state).toBe('cleared');

    // An edit of an approved or a scheduled item sends it back too, unscheduled.
    for (const path of [['approved'], ['approved', 'scheduled']] as const) {
      const again = await submitItem(deps, createItem(db, { ...POST, source: 'manual', source_ref: null, ai: false }, staff).id, staff, AbortSignal.timeout(5000));
      let cur: ContentStatus = 'in_review';
      for (const next of path) {
        transition(db, again.id, [cur], next, next === 'scheduled' ? { scheduled_for: '2026-11-12T17:00:00.000Z' } : {}, staff);
        cur = next;
      }
      expect(updateItem(db, again.id, POST, staff)).toMatchObject({ status: 'drafting', scheduled_for: null });
    }
    // An edit from an old version is stale and changes nothing.
    expect(codeOf(() => updateItem(db, item.id, { ...POST, body: 'Gone', version: inReview.version }, staff))).toBe('stale');
    expect(getItem(db, item.id)?.body).toBe(`${POST.body} See you soon!`);
    // A forged version is refused by approve as well.
    const fresh = await submitItem(deps, createItem(db, { ...POST, source: 'manual', source_ref: null, ai: false }, staff).id, staff, AbortSignal.timeout(5000));
    await expect(approveContent(deps, fresh.id, fresh.version + 7, staff, AbortSignal.timeout(5000), { closeItem: true })).rejects.toMatchObject({ code: 'stale' });
    expect(getItem(db, fresh.id)?.status).toBe('in_review');
  });

  /** Two workers on the item's database file, started in the same instant. */
  async function race(deps: TestDeps, jobs: Record<string, unknown>[]): Promise<{ status?: string; error?: string }[]> {
    const start = new Int32Array(new SharedArrayBuffer(4));
    const workers = jobs.map(
      (job) =>
        new Worker(new URL('./race.worker.mjs', import.meta.url), {
          execArgv: ['--experimental-transform-types', '--no-warnings'],
          workerData: { file: deps.db.name, clock: Date.parse(T0), start: start.buffer, ...job },
        }),
    );
    const outcomes = workers.map(
      (w) =>
        new Promise<{ status?: string; error?: string }>((resolve, reject) => {
          w.on('error', reject);
          w.on('message', (msg: unknown) => {
            if (msg !== 'ready') resolve(msg as { status?: string; error?: string });
          });
        }),
    );
    await Promise.all(workers.map((w) => new Promise((resolve) => w.once('message', resolve))));
    Atomics.store(start, 0, 1);
    Atomics.notify(start, 0);
    return Promise.all(outcomes);
  }

  it('two approvals at once: one wins, the other is stale', async () => {
    const { deps, staff, other } = rig();
    const { db } = deps;
    const item = await submitItem(deps, createItem(db, { ...POST, source: 'manual', source_ref: null, ai: false }, staff).id, staff, AbortSignal.timeout(5000));
    // Each approver saw the same version.
    const results = await race(deps, [
      { mode: 'approve', id: item.id, version: item.version, staffId: staff.id },
      { mode: 'approve', id: item.id, version: item.version, staffId: other.id },
    ]);
    expect(results.filter((r) => r.status === 'approved')).toHaveLength(1);
    expect(results.map((r) => r.error).filter(Boolean)).toEqual(['stale']);
    expect(getItem(db, item.id)).toMatchObject({ status: 'approved', version: item.version + 1, approval_id: null });
    expect(db.prepare("SELECT COUNT(*) FROM audit_log WHERE action = 'content.approve'").pluck().get()).toBe(1);
  });

  it('an edit racing an approval: exactly one lands', async () => {
    const { deps, staff, other } = rig();
    const { db } = deps;
    const item = await submitItem(deps, createItem(db, { ...POST, source: 'manual', source_ref: null, ai: false }, staff).id, staff, AbortSignal.timeout(5000));
    const EDITED = 'Brush, floss and smile. Now 50% off whitening! #smile';
    const results = await race(deps, [
      { mode: 'edit', id: item.id, staffId: staff.id, input: { ...POST, body: EDITED, version: item.version } },
      { mode: 'approve', id: item.id, version: item.version, staffId: other.id },
    ]);
    expect(results.filter((r) => r.status !== undefined)).toHaveLength(1);
    expect(results.map((r) => r.error).filter(Boolean)).toEqual(['stale']);
    const after = getItem(db, item.id)!;
    expect(after.version).toBe(item.version + 1);
    // Whichever landed, an approved item holds the text that was approved, never the edit.
    expect([after.status, after.body]).toEqual(after.status === 'approved' ? ['approved', POST.body] : ['drafting', EDITED]);
    const actions = db.prepare("SELECT action FROM audit_log WHERE action IN ('content.update', 'content.approve')").pluck().all();
    expect(actions).toEqual([after.status === 'approved' ? 'content.approve' : 'content.update']);
  });
});
