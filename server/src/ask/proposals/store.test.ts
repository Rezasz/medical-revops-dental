import { afterEach, describe, expect, it } from 'vitest';
import { seedAgent, tmpDb, type TmpDb } from '../../../test/helpers.js';
import { PROPOSAL_TTL_MS, PROPOSALS_PENDING_MAX, type ProposalPreview, type SessionUser } from '../../contracts.js';
import { setClockForTests, setDemoOffsetMs } from '../../lib/clock.js';
import { claimProposal, declineRow, expireProposals, getProposal, insertProposal, listProposals, proposalView, settleProposal } from './store.js';
import { argsHash } from './token.js';

// The proposals table (FD-60): one pending row per proposal with its audit, a claim that only a pending row passes, and
// expiry by real time. A real database; the clock is frozen first.

const REAL = Date.parse('2026-11-10T17:00:00.000Z'); // Tuesday 10:00 in Phoenix
let realMs = REAL;
let tmp: TmpDb | undefined;
afterEach(() => {
  tmp?.cleanup();
  tmp = undefined;
  setClockForTests(null);
});

const PREVIEW: ProposalPreview = { eyebrow: 'NEEDS YOUR OK · OUTREACH', title: 'Pause all outreach', rows: [], message: null, confirm_label: 'Pause outreach', recipients: 0 };

function rig() {
  realMs = REAL;
  setClockForTests(() => realMs);
  tmp = tmpDb();
  const db = tmp.db;
  const a = seedAgent(db, { first_name: 'Tamsin', last_name: 'Orrell', role: 'staff' });
  const b = seedAgent(db, { first_name: 'Brio', last_name: 'Halvard', role: 'admin' });
  const staff: SessionUser = { kind: 'staff', staff_id: a.id, role: 'staff' };
  const admin: SessionUser = { kind: 'staff', staff_id: b.id, role: 'admin' };
  const audits = () =>
    (db.prepare("SELECT actor_kind, actor_id, action, target_kind, target_id, detail FROM audit_log WHERE action LIKE 'assistant.%' ORDER BY id").all() as { action: string; detail: string }[]).map((r) => ({
      ...r,
      detail: JSON.parse(r.detail) as unknown,
    }));
  return { db, staff, admin, a, b, audits };
}

describe('the proposals store', () => {
  it('a proposal is stored pending with canonical args, their hash and real-time expiry, and audited once with ids only', () => {
    const r = rig();
    // The practice clock is a day ahead of the real one: expiry ignores it.
    setDemoOffsetMs(86_400_000);
    const row = insertProposal(r.db, r.staff, 'message', { body: 'See you at 9.', conversation_id: 12 }, PREVIEW);
    expect(row).toMatchObject({ user_key: `staff:${r.a.id}`, kind: 'message', state: 'pending', outcome: null, error: null, decided_at: null });
    expect(row.args).toBe('{"body":"See you at 9.","conversation_id":12}');
    expect(row.args_hash).toBe(argsHash({ conversation_id: 12, body: 'See you at 9.' }));
    expect(row.expires_ms).toBe(REAL + PROPOSAL_TTL_MS);
    expect(JSON.parse(row.preview)).toEqual(PREVIEW);
    expect(r.audits()).toEqual([{ actor_kind: 'staff', actor_id: r.a.id, action: 'assistant.propose', target_kind: 'proposal', target_id: String(row.id), detail: { kind: 'message', proposal: row.id } }]);
    const owner = insertProposal(r.db, { kind: 'owner' }, 'pause_outreach', {}, PREVIEW);
    expect(owner.user_key).toBe('owner');
  });

  it('the claim passes once, and only for a pending row; a decline only from pending', () => {
    const r = rig();
    const row = insertProposal(r.db, r.staff, 'pause_outreach', {}, PREVIEW);
    expect(claimProposal(r.db, row.id)).toBe(true);
    expect(claimProposal(r.db, row.id)).toBe(false);
    expect(getProposal(r.db, row.id)?.state).toBe('running');
    expect(declineRow(r.db, row, r.staff)).toBe(false);
    const done = settleProposal(r.db, getProposal(r.db, row.id)!, r.staff, { ok: true, outcome: 'Outreach paused' });
    expect(done).toMatchObject({ state: 'done', outcome: 'Outreach paused', error: null });
    expect(done.decided_at).not.toBeNull();
    expect(claimProposal(r.db, row.id)).toBe(false);

    const other = insertProposal(r.db, r.staff, 'pause_outreach', {}, PREVIEW);
    expect(declineRow(r.db, other, r.staff)).toBe(true);
    expect(declineRow(r.db, other, r.staff)).toBe(false);
    expect(claimProposal(r.db, other.id)).toBe(false);
    const failed = insertProposal(r.db, r.staff, 'pause_outreach', {}, PREVIEW);
    expect(claimProposal(r.db, failed.id)).toBe(true);
    expect(settleProposal(r.db, getProposal(r.db, failed.id)!, r.staff, { ok: false, code: 'already_paused' })).toMatchObject({ state: 'failed', outcome: null, error: 'already_paused' });
    expect(r.audits().filter((a) => a.action === 'assistant.decide').map((a) => a.detail)).toEqual([
      { kind: 'pause_outreach', proposal: row.id, decision: 'approve', outcome: 'done' },
      { kind: 'pause_outreach', proposal: other.id, decision: 'decline', outcome: 'declined' },
      { kind: 'pause_outreach', proposal: failed.id, decision: 'approve', outcome: 'already_paused' },
    ]);
  });

  it('expireProposals expires only pending rows past real time, each audited once by the system; the demo clock moves none', () => {
    const r = rig();
    const first = insertProposal(r.db, r.staff, 'pause_outreach', {}, PREVIEW);
    realMs += 60_000;
    const second = insertProposal(r.db, r.staff, 'pause_outreach', {}, PREVIEW);
    const ran = insertProposal(r.db, r.staff, 'pause_outreach', {}, PREVIEW);
    claimProposal(r.db, ran.id);
    // A demo jump of a week expires nothing: expiry is real time.
    setDemoOffsetMs(7 * 86_400_000);
    expect(expireProposals(r.db, realMs)).toBe(0);
    // At its expiry to the millisecond the first one ends; the second has a minute left.
    expect(expireProposals(r.db, first.expires_ms)).toBe(1);
    expect(expireProposals(r.db, first.expires_ms)).toBe(0);
    expect([getProposal(r.db, first.id)?.state, getProposal(r.db, second.id)?.state, getProposal(r.db, ran.id)?.state]).toEqual(['expired', 'pending', 'running']);
    expect(expireProposals(r.db, second.expires_ms + 1)).toBe(1);
    const expired = r.audits().filter((a) => a.action === 'assistant.decide');
    expect(expired).toEqual([
      { actor_kind: 'system', actor_id: null, action: 'assistant.decide', target_kind: 'proposal', target_id: String(first.id), detail: { kind: 'pause_outreach', proposal: first.id, decision: 'expire', outcome: 'expired' } },
      { actor_kind: 'system', actor_id: null, action: 'assistant.decide', target_kind: 'proposal', target_id: String(second.id), detail: { kind: 'pause_outreach', proposal: second.id, decision: 'expire', outcome: 'expired' } },
    ]);
  });

  it(`at most ${PROPOSALS_PENDING_MAX} pending a person: the oldest are expired and audited; another person's are untouched`, () => {
    const r = rig();
    const theirs = insertProposal(r.db, r.admin, 'pause_outreach', {}, PREVIEW);
    const mine = Array.from({ length: PROPOSALS_PENDING_MAX + 2 }, () => insertProposal(r.db, r.staff, 'pause_outreach', {}, PREVIEW));
    const states = mine.map((m) => getProposal(r.db, m.id)?.state);
    expect(states.slice(0, 2)).toEqual(['expired', 'expired']);
    expect(states.slice(2).every((s) => s === 'pending')).toBe(true);
    expect(getProposal(r.db, theirs.id)?.state).toBe('pending');
    const expired = r.audits().filter((a) => a.action === 'assistant.decide').map((a) => a.detail);
    expect(expired).toEqual([0, 1].map((i) => ({ kind: 'pause_outreach', proposal: mine[i]!.id, decision: 'expire', outcome: 'expired' })));
  });

  it("a view carries the token only when handed one; lists are staff's own and admins' all, newest first, paged, with no token", () => {
    const r = rig();
    const row = insertProposal(r.db, r.staff, 'pause_outreach', {}, PREVIEW);
    expect(proposalView(r.db, row, 'p1.x')).toMatchObject({ id: row.id, kind: 'pause_outreach', state: 'pending', token: 'p1.x', preview: PREVIEW, expires_at: new Date(REAL + PROPOSAL_TTL_MS).toISOString(), by: 'Tamsin Orrell' });
    expect(proposalView(r.db, row, null).token).toBeNull();
    const theirs = insertProposal(r.db, r.admin, 'pause_outreach', {}, PREVIEW);
    expect(listProposals(r.db, r.staff, false, null).proposals.map((p) => p.id)).toEqual([row.id]);
    expect(listProposals(r.db, r.admin, true, null).proposals.map((p) => p.id)).toEqual([theirs.id, row.id]);
    for (let i = 0; i < 55; i++) insertProposal(r.db, r.admin, 'pause_outreach', {}, PREVIEW);
    const page = listProposals(r.db, r.admin, true, null);
    expect(page.proposals).toHaveLength(50);
    expect(page.next).not.toBeNull();
    const rest = listProposals(r.db, r.admin, true, Number(page.next));
    expect(rest.proposals.at(-1)?.id).toBe(row.id);
    expect(rest.next).toBeNull();
    expect([...page.proposals, ...rest.proposals].every((p) => p.token === null)).toBe(true);
    expect(proposalView(r.db, insertProposal(r.db, { kind: 'owner' }, 'pause_outreach', {}, PREVIEW), null).by).toBe('Owner');
  });
});
