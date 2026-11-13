import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addCrmPatient, freezeClock, makeDeps, seedAgent, type TestDeps, type TmpDb } from '../../test/helpers.js';
import type { ConversationRow } from '../contracts.js';
import { getConversation, listEvents } from '../conversations/core.js';
import { createTeam } from '../conversations/teams.js';
import { now as clockNow } from '../lib/clock.js';
import { addBusinessDays } from '../practice/hours.js';
import { getPracticeProfile } from '../practice/profile.js';
import { seedWorkflows } from '../workflows/store.js';
import { EXCEPTION_CHECKS } from './checks.js';
import { APPROVAL_KINDS, ApprovalError, CONTENT_APPROVAL_SEED, REVIEW_REPLY_APPROVAL_SEED, approvalActions, requestApproval, type ApprovalKind } from './approvals.js';
import { runAction } from './run.js';
import { getCheck } from './store.js';
import { exceptionView, findException, type Registry } from './view.js';

// Tuesday 2026-11-10 04:59 practice time.
const NOW = '2026-11-10T11:59:00.000Z';
const SYSTEM = { kind: 'workflow', key: 'content_approval' } as const;

// A test-only kind: the real list is empty until FD-70 and FD-75 add theirs, and this file never edits it.
interface Calls {
  approve: { ref: string; actor: string }[];
  decline: { ref: string; why: string | null }[];
}
let calls: Calls;
let approveWith: { ok: true; outcome: string } | { ok: false; message: string };

const testKind = (over: Partial<ApprovalKind> & Pick<ApprovalKind, 'kind' | 'workflow_key'>): ApprovalKind => ({
  label: 'Test post',
  approve_label: 'Publish the post',
  due: { business_days: 2 },
  async approve(_deps, ref, actor) {
    calls.approve.push({ ref, actor: actor.kind });
    return approveWith;
  },
  async decline(_deps, ref, why) {
    calls.decline.push({ ref, why });
  },
  ...over,
});
const KINDS: readonly ApprovalKind[] = [
  testKind({ kind: 'test_post', workflow_key: 'content_approval' }),
  testKind({ kind: 'test_reply', workflow_key: 'review_reply_approval', label: 'Test reply', approve_label: 'Post the reply', due: { hours: 6 } }),
];
const actions = approvalActions(() => KINDS);
const REG: Registry = { checks: EXCEPTION_CHECKS, actions: [actions.approve, actions.decline] };

let made: { deps: TestDeps; tmp: TmpDb };
let restore: () => void;
let user: { kind: 'staff'; staff_id: number; role: 'staff' };
beforeEach(() => {
  restore = freezeClock(NOW);
  calls = { approve: [], decline: [] };
  approveWith = { ok: true, outcome: 'posted' };
  made = makeDeps();
  const { db } = made.deps;
  createTeam(db, { key: 'front_office', name: 'Front Office' });
  expect(seedWorkflows(db, 'atlantic', [CONTENT_APPROVAL_SEED, REVIEW_REPLY_APPROVAL_SEED]).written).toEqual(['content_approval', 'review_reply_approval']);
  addCrmPatient(db, { id: 'p_a001' });
  user = { kind: 'staff', staff_id: seedAgent(db, { first_name: 'Oriel', last_name: 'Quast', role: 'staff' }).id, role: 'staff' };
});
afterEach(async () => {
  await made.deps.connectors.close();
  made.tmp.cleanup();
  restore();
});

const ask = (kind: string, ref: string, over: { title?: string; patient_id?: string | null } = {}): ConversationRow =>
  requestApproval(made.deps.db, kind, { ref, title: over.title ?? 'Spring special post', patient_id: over.patient_id ?? null, preview: [{ label: 'Caption', value: 'Two cleanings, one price' }, { label: 'Channel', value: 'Instagram' }] }, SYSTEM, KINDS);
const act = (id: number, name: string, input: Record<string, unknown> = {}, dry = false) => runAction(made.deps, id, name, { input, dry_run: dry }, user, new AbortController().signal, REG);
const viewOf = (id: number) => exceptionView(made.deps, findException(made.deps.db, id, REG) as NonNullable<ReturnType<typeof findException>>, new Date(), new AbortController().signal, REG);

describe('approval queues', () => {
  it('requestApproval opens one item with its preview and due', async () => {
    const { db } = made.deps;
    const item = ask('test_post', 'post_1');
    expect(item).toMatchObject({ status: 'open', ops_type: 'exc_content_approval', ops_ref: 'exc:content_approval:test_post:post_1', title: 'Spring special post', promise_kind: 'due', patient_id: null });
    expect(item.team_id).toBe(db.prepare("SELECT id FROM teams WHERE key = 'front_office'").pluck().get());
    // Two business days on, set by the kind's `due`, not FD-54's one.
    expect(item.promise_due_at).toBe(addBusinessDays(clockNow(), 2, getPracticeProfile(db)).toISOString());

    const v = await viewOf(item.id);
    expect(v).toMatchObject({ check: 'content_approval', check_label: 'Content approval', ref: 'test_post:post_1', state: 'pending', state_label: 'Waiting for approval', resolved: false });
    expect(v.facts).toEqual([
      { label: 'Type', value: 'Test post' },
      { label: 'Caption', value: 'Two cleanings, one price' },
      { label: 'Channel', value: 'Instagram' },
      { label: 'On approve', value: 'Publish the post' },
    ]);
    expect(v.checklist).toEqual([{ id: 'approve', label: 'Approval', state: 'todo', detail: null }]);
    expect(v.actions.map((a) => [a.name, a.label, a.primary, a.confirm])).toEqual([
      ['approve', 'Approve', true, 'Approve this?'],
      ['decline', 'Decline', false, null],
    ]);

    // The same request again is the same item, and nothing else is written.
    const events = listEvents(db, item.id).length;
    expect(ask('test_post', 'post_1').id).toBe(item.id);
    expect(listEvents(db, item.id)).toHaveLength(events);
    expect(db.prepare("SELECT COUNT(*) FROM conversations WHERE ops_type = 'exc_content_approval'").pluck().get()).toBe(1);

    // A patient is linked when one is given; due in real hours when the kind says so; and a review reply opens in its own queue.
    const reply = ask('test_reply', 'rev_9', { title: 'Reply to a review', patient_id: 'p_a001' });
    expect(reply).toMatchObject({ ops_type: 'exc_review_reply_approval', patient_id: 'p_a001' });
    expect(reply.promise_due_at).toBe(new Date(clockNow().getTime() + 6 * 3_600_000).toISOString());
    const rv = await viewOf(reply.id);
    expect(rv).toMatchObject({ check: 'review_reply_approval', check_label: 'Review-reply approval', patient_id: 'p_a001' });
    expect(EXCEPTION_CHECKS.find((c) => c.key === 'content_approval')?.ops_type).not.toBe(EXCEPTION_CHECKS.find((c) => c.key === 'review_reply_approval')?.ops_type);

    // An unknown kind throws, and opens nothing.
    const before = db.prepare('SELECT COUNT(*) FROM conversations').pluck().get();
    expect(() => ask('no_such_kind', 'x')).toThrow(ApprovalError);
    expect(() => ask('no_such_kind', 'x')).toThrow('unknown_kind');
    expect(db.prepare('SELECT COUNT(*) FROM conversations').pluck().get()).toBe(before);
    // The shipped list holds FD-70's review replies and FD-75's content: with it, this test's kinds are unknown.
    expect(APPROVAL_KINDS.map((k) => k.kind)).toEqual(['review_reply', 'content']);
    expect(() => requestApproval(db, 'test_post', { ref: 'y', title: 't', patient_id: null, preview: [] }, SYSTEM)).toThrow('unknown_kind');
  });

  it('approve runs the kind and resolves; a failed approve keeps the item with its message', async () => {
    const { db } = made.deps;
    const item = ask('test_post', 'post_2');

    // A dry run runs nothing of the kind's.
    expect(await act(item.id, 'approve', {}, true)).toMatchObject({ ok: true, outcome: 'approved', dry_run: true });
    expect(calls.approve).toEqual([]);

    // The kind cannot do it now: the item stays, and the checklist line carries the kind's fixed sentence.
    const long = `Could not publish. ${'x'.repeat(300)}`;
    approveWith = { ok: false, message: long };
    const failed = await act(item.id, 'approve');
    expect(failed).toMatchObject({ ok: true, outcome: 'approve_failed', view: { resolved: false } });
    if (!failed.ok) throw new Error('unreachable');
    expect(failed.view.checklist).toEqual([{ id: 'approve', label: 'Approval', state: 'failed', detail: long.slice(0, 200) }]);
    expect(getConversation(db, item.id)?.status).toBe('open');
    expect(getCheck(db, 'content_approval', 'test_post:post_2')).toMatchObject({ state: 'pending', lease_until: null, data: { approve_message: long.slice(0, 200), kind: 'test_post' } });
    expect(calls.approve).toEqual([{ ref: 'post_2', actor: 'staff' }]);

    // Tried again once it can: it runs, and the item resolves with the kind's outcome.
    approveWith = { ok: true, outcome: 'posted' };
    const ok = await act(item.id, 'approve');
    expect(ok).toMatchObject({ ok: true, outcome: 'posted', view: { resolved: true } });
    expect(getConversation(db, item.id)?.status).toBe('resolved');
    expect(calls.approve).toHaveLength(2);
    expect(listEvents(db, item.id).filter((e) => e.type === 'exception' && e.detail.action === undefined).map((e) => e.detail.outcome)).toEqual(['raised', 'posted']);
    // Closed: a second click finds nothing to work.
    expect(await act(item.id, 'approve')).toMatchObject({ ok: false, error: 'not_found' });
    expect(calls.approve).toHaveLength(2);
  });

  it('approve takes the lease: two clicks at once run the kind once', async () => {
    const item = ask('test_post', 'post_3');
    const both = await Promise.all([act(item.id, 'approve'), act(item.id, 'approve')]);
    expect(both.map((r) => (r.ok ? r.outcome : r.error)).sort()).toEqual(['busy', 'posted']);
    expect(calls.approve).toHaveLength(1);
  });

  it("decline runs the kind's decline and resolves", async () => {
    const { db } = made.deps;
    const a = ask('test_post', 'post_4');
    const b = ask('test_post', 'post_5');
    expect((await viewOf(a.id)).actions.find((x) => x.name === 'decline')?.fields).toEqual([{ name: 'why', label: 'Why? (optional)', type: 'text', max: 200 }]);
    expect(await act(a.id, 'decline', { why: 'x'.repeat(201) })).toMatchObject({ ok: false, error: 'invalid' });
    expect(calls.decline).toEqual([]);

    expect(await act(a.id, 'decline', { why: 'Off brand' }, true)).toMatchObject({ ok: true, outcome: 'declined', dry_run: true });
    expect(calls.decline).toEqual([]);

    expect(await act(a.id, 'decline', { why: 'Off brand' })).toMatchObject({ ok: true, outcome: 'declined', view: { resolved: true } });
    expect(await act(b.id, 'decline')).toMatchObject({ ok: true, outcome: 'declined' });
    expect(calls.decline).toEqual([
      { ref: 'post_4', why: 'Off brand' },
      { ref: 'post_5', why: null },
    ]);
    expect(getConversation(db, a.id)?.status).toBe('resolved');
    expect(calls.approve).toEqual([]);
    // The reason goes to the kind, never into the event or the audit row.
    expect(JSON.stringify(listEvents(db, a.id))).not.toContain('Off brand');
    expect(JSON.stringify(db.prepare("SELECT detail FROM audit_log WHERE action = 'exception.action'").all())).not.toContain('Off brand');
  });

  it('the preview is capped at 12 entries, 60-character labels and 500-character values, and reaches no event or audit row', async () => {
    const { db } = made.deps;
    const preview = Array.from({ length: 15 }, (_, i) => ({ label: `L${i}_${'l'.repeat(100)}`, value: `PVMARK${i}_${'v'.repeat(700)}` }));
    const item = requestApproval(db, 'test_post', { ref: 'post_cap', title: 'Capped preview', patient_id: null, preview }, SYSTEM, KINDS);
    const stored = (getCheck(db, 'content_approval', 'test_post:post_cap')?.data.preview ?? []) as { label: string; value: string }[];
    expect(stored).toHaveLength(12);
    expect(stored.map((p) => p.label.length)).toEqual(Array(12).fill(60));
    expect(stored.map((p) => p.value.length)).toEqual(Array(12).fill(500));
    // The card shows the capped entries: 12, plus the type and the on-approve facts.
    expect((await viewOf(item.id)).facts).toHaveLength(14);

    // Approve (it fails, then it works) and decline: no event and no audit row carries the preview.
    approveWith = { ok: false, message: 'Not now.' };
    await act(item.id, 'approve');
    approveWith = { ok: true, outcome: 'posted' };
    await act(item.id, 'approve');
    const other = requestApproval(db, 'test_post', { ref: 'post_cap2', title: 'Capped preview two', patient_id: null, preview }, SYSTEM, KINDS);
    await act(other.id, 'decline', { why: 'No' });
    for (const id of [item.id, other.id]) expect(JSON.stringify(listEvents(db, id))).not.toContain('PVMARK');
    expect(JSON.stringify(db.prepare('SELECT detail FROM audit_log').all())).not.toContain('PVMARK');
  });
});
