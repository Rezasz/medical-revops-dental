// FD-75's approval kind on FD-57's queue, through the real route: POST /api/exceptions/:id/actions/approve. FD-57's
// route lets any signed-in user act, so the kind refuses the owner itself and re-checks the text. No patient is
// featured here (consent is consent.test.ts's), so no connector is needed. Names are invented.
import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, freezeClock, seedAgent, type TestApp } from '../../test/helpers.js';
import type { ExceptionActionResult } from '../contracts.js';
import { getConversation } from '../conversations/core.js';
import { createTeam } from '../conversations/teams.js';
import { CONTENT_APPROVAL_SEED } from '../exceptions/approvals.js';
import { getCheck } from '../exceptions/store.js';
import { seedWorkflows } from '../workflows/store.js';
import { createItem, getItem, submitItem } from './store.js';

let t: TestApp | null = null;
let restore: (() => void) | null = null;
afterEach(async () => {
  await t?.cleanup();
  t = null;
  restore?.();
  restore = null;
});

let ipSeq = 0;
const freshIp = (): string => `10.75.${Math.floor(++ipSeq / 250)}.${(ipSeq % 250) + 1}`;

async function rig(now: string) {
  restore = freezeClock(now);
  t = await buildTestApp();
  const app = t;
  createTeam(app.db, { key: 'front_office', name: 'Front Office' });
  seedWorkflows(app.db, 'atlantic', [CONTENT_APPROVAL_SEED]);
  const member = seedAgent(app.db, { first_name: 'Tamsin', last_name: 'Vellacott', role: 'staff' });
  const staff = { kind: 'staff' as const, id: member.id };
  const cookies = {
    owner: authCookie(app.app, app.db, { kind: 'owner' }),
    member: authCookie(app.app, app.db, { kind: 'staff', staff_id: member.id, role: 'staff' }),
  };
  const call = async <T = Record<string, unknown>>(url: string, cookie: string, payload: unknown = {}): Promise<{ status: number; body: T }> => {
    const res = await app.app.inject({ method: 'POST', url, headers: { cookie }, payload: payload as object, remoteAddress: freshIp() });
    return { status: res.statusCode, body: JSON.parse(res.body) as T };
  };
  /** A post submitted by the staff member: in review, with its approval item open. */
  const inReview = async (body = 'Fresh breath and a bright smile start with a check-up. #smile') => {
    const id = createItem(
      app.db,
      { type: 'social_post', title: 'Check-up season', body, visual: null, channels: ['instagram'], tags: [], featured_patient_id: null, source: 'manual', source_ref: null, ai: false },
      staff,
    ).id;
    const item = await submitItem(app.deps, id, staff, AbortSignal.timeout(5000));
    expect(item.status).toBe('in_review');
    return { id, approval: item.approval_id as number };
  };
  return { app, cookies, call, inReview, memberId: member.id };
}

describe('the content approval kind', () => {
  it("approve through FD-57's route moves the item; the owner and a hit are refused", async () => {
    const r = await rig('2026-11-10T17:00:00.000Z');
    const a = await r.inReview();
    const approve = (approval: number, cookie: string) => r.call<ExceptionActionResult>(`/api/exceptions/${approval}/actions/approve`, cookie);
    const message = (id: number): unknown => getCheck(r.app.db, 'content_approval', `content:${id}`)?.data.approve_message;

    // The owner is signed in, but not as a named staff member: the item stays, with the kind's sentence.
    const byOwner = await approve(a.approval, r.cookies.owner);
    expect(byOwner.status).toBe(200);
    expect(byOwner.body).toMatchObject({ ok: true, outcome: 'approve_failed' });
    expect(getItem(r.app.db, a.id)).toMatchObject({ status: 'in_review', approval_id: a.approval });
    expect(message(a.id)).toBe('Sign in as yourself to approve content.');
    expect(r.app.db.prepare("SELECT COUNT(*) FROM audit_log WHERE action = 'content.approve'").pluck().get()).toBe(0);

    // A hit found after submit (the text changed under the item): refused, and the item stays in review.
    const b = await r.inReview();
    r.app.db.prepare('UPDATE content_items SET body = ? WHERE id = ?').run('Two cleanings for $99 this month only. #smile', b.id);
    expect((await approve(b.approval, r.cookies.member)).body).toMatchObject({ ok: true, outcome: 'approve_failed' });
    expect(getItem(r.app.db, b.id)?.status).toBe('in_review');
    expect(message(b.id)).toBe('The content breaks a content rule. Edit it on Content before approving.');

    // The staff member approves: the item moves, as them, and the approval item closes.
    const ok = await approve(a.approval, r.cookies.member);
    expect(ok.body).toMatchObject({ ok: true, outcome: 'approved' });
    expect(getItem(r.app.db, a.id)).toMatchObject({ status: 'approved', approval_id: null, review_note: null });
    expect(getCheck(r.app.db, 'content_approval', `content:${a.id}`)?.state).toBe('cleared');
    expect(r.app.db.prepare("SELECT actor_kind, actor_id, detail FROM audit_log WHERE action = 'content.approve'").all()).toEqual([
      { actor_kind: 'staff', actor_id: r.memberId, detail: JSON.stringify({ item: a.id }) },
    ]);
  });

  it('the item is due 1 business day out', async () => {
    // Friday 2026-11-13 10:00 in Phoenix: one business day on is Monday at the same time.
    const r = await rig('2026-11-13T17:00:00.000Z');
    const a = await r.inReview();
    expect(getConversation(r.app.db, a.approval)).toMatchObject({ ops_type: 'exc_content_approval', promise_kind: 'due', promise_due_at: '2026-11-16T17:00:00.000Z' });
  });
});
