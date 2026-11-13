import { afterEach, describe, expect, it } from 'vitest';
import { makeDeps, seedAgent, type TestDeps, type TmpDb } from '../../../test/helpers.js';
import type { ProposalPreview, SessionUser } from '../../contracts.js';
import { createTeam } from '../../conversations/teams.js';
import { EXCEPTION_CHECKS } from '../../exceptions/checks.js';
import { settingsOf } from '../../exceptions/engine.js';
import { exceptionLive } from '../../exceptions/live.js';
import { setClockForTests } from '../../lib/clock.js';
import { WORKFLOW_SEEDS } from '../../workflows/seeds.js';
import { getWorkflow, seedWorkflows } from '../../workflows/store.js';
import type { WorkflowRecord } from '../../workflows/types.js';
import { PROPOSALS_SEED, proposalsCheck } from './check.js';
import { claimProposal, declineRow, getProposal, insertProposal, settleProposal } from './store.js';

// The proposals' pattern-3 check (FD-60): a seed on in Atlantic, an `expire` job every 5 minutes that expires what real
// time has passed and raises no item, and a live view counted from the proposals table. A real database; the clock is
// frozen first.

const T0 = Date.parse('2026-11-10T17:00:00.000Z');
let clockMs = T0;
let made: { deps: TestDeps; tmp: TmpDb } | undefined;
afterEach(async () => {
  await made?.deps.connectors.close();
  made?.tmp.cleanup();
  made = undefined;
  setClockForTests(null);
});

const PREVIEW: ProposalPreview = { eyebrow: 'NEEDS YOUR OK · OUTREACH', title: 'Pause all outreach', rows: [], message: null, confirm_label: 'Pause outreach', recipients: 0 };
const BUDGET = { sends: 10, perWorkflow: 10, deadlineMs: Number.MAX_SAFE_INTEGER };

function rig() {
  clockMs = T0;
  setClockForTests(() => clockMs);
  made = makeDeps();
  const { deps, tmp } = made;
  for (const [key, name] of [['front_office', 'Front Office'], ['billing', 'Billing'], ['clinical', 'Clinical']] as const) createTeam(tmp.db, { key, name });
  seedWorkflows(tmp.db, 'atlantic');
  const a = seedAgent(tmp.db, { first_name: 'Tamsin', last_name: 'Orrell', role: 'staff' });
  const staff: SessionUser = { kind: 'staff', staff_id: a.id, role: 'staff' };
  return { deps, db: tmp.db, staff };
}

describe('the assistant proposals check', () => {
  it('is seeded last, on in Atlantic for Front Office; every exception seed parses back unchanged', () => {
    expect(PROPOSALS_SEED).toEqual({
      key: 'assistant_proposals',
      name: 'Assistant proposals',
      description: expect.any(String) as unknown,
      pattern: 'exception',
      kind: null,
      settings: { team_key: 'front_office' },
      on_in_atlantic: true,
      banner: null,
    });
    expect(PROPOSALS_SEED.key).not.toMatch(/_\d+$/);
    expect(WORKFLOW_SEEDS.at(-1)).toBe(PROPOSALS_SEED);
    expect(EXCEPTION_CHECKS.at(-1)).toBe(proposalsCheck);
    expect(proposalsCheck).toMatchObject({ key: 'assistant_proposals', ops_type: 'exc_assistant_proposals', label: 'Assistant proposals', requests: true, roles: [] });
    expect(proposalsCheck.schedule({ team_key: 'front_office' })).toEqual([{ job: 'expire', kind: 'every', every_minutes: 5 }]);
    expect(proposalsCheck.settings.safeParse({ team_key: 'front_office', extra: 1 }).success).toBe(false);
    const union = settingsOf(EXCEPTION_CHECKS);
    const exceptions = WORKFLOW_SEEDS.filter((s) => s.pattern === 'exception');
    expect(exceptions.map((s) => s.key)).toContain('assistant_proposals');
    for (const s of exceptions) {
      const own = EXCEPTION_CHECKS.find((c) => c.key === s.key)?.settings.safeParse(s.settings);
      expect(own?.success, s.key).toBe(true);
      expect(own?.data, s.key).toEqual(s.settings);
      expect(union.parse(s.settings), s.key).toEqual(s.settings);
    }
    const { db } = rig();
    expect(getWorkflow(db, 'assistant_proposals')).toMatchObject({ pattern: 'exception', status: 'on', settings: { team_key: 'front_office' } });
  });

  it('the expire job expires what real time has passed, each audited by the system, and raises no item', async () => {
    const { deps, db, staff } = rig();
    const old = insertProposal(db, staff, 'pause_outreach', {}, PREVIEW);
    clockMs += 120_000;
    const fresh = insertProposal(db, staff, 'pause_outreach', {}, PREVIEW);
    const wf = getWorkflow(db, 'assistant_proposals')!;
    const run = () => proposalsCheck.run(deps, wf as WorkflowRecord<{ team_key: string }>, 'expire', new Date(clockMs), BUDGET, new AbortController().signal);
    expect(await run()).toEqual({ checked: 0, failed: 0, cleared: 0, more: false });
    clockMs = old.expires_ms;
    expect(await run()).toEqual({ checked: 1, failed: 0, cleared: 0, more: false });
    expect([getProposal(db, old.id)?.state, getProposal(db, fresh.id)?.state]).toEqual(['expired', 'pending']);
    expect(db.prepare("SELECT COUNT(*) FROM audit_log WHERE action = 'assistant.decide' AND actor_kind = 'system'").pluck().get()).toBe(1);
    expect(db.prepare('SELECT COUNT(*) FROM exception_checks').pluck().get()).toBe(0);
    expect(db.prepare("SELECT COUNT(*) FROM conversations WHERE kind = 'operations'").pluck().get()).toBe(0);
  });

  it('its live view counts the table: proposed, your OK and ran, the week’s outcomes, and pending now', () => {
    const { deps, db, staff } = rig();
    // Eight days ago: outside the week.
    clockMs = T0 - 8 * 86_400_000;
    const ancient = insertProposal(db, staff, 'pause_outreach', {}, PREVIEW);
    declineRow(db, ancient, staff);
    clockMs = T0;
    const made7 = Array.from({ length: 6 }, () => insertProposal(db, staff, 'message', { n: Math.random() }, PREVIEW));
    const [done, failed, declined, expiring, running] = made7 as [typeof made7[number], typeof made7[number], typeof made7[number], typeof made7[number], typeof made7[number]];
    claimProposal(db, done.id);
    settleProposal(db, getProposal(db, done.id)!, staff, { ok: true, outcome: 'Sent' });
    claimProposal(db, failed.id);
    settleProposal(db, getProposal(db, failed.id)!, staff, { ok: false, code: 'opted_out' });
    declineRow(db, declined, staff);
    db.prepare("UPDATE assistant_proposals SET state = 'expired', decided_at = ? WHERE id = ?").run(new Date(T0).toISOString(), expiring.id);
    claimProposal(db, running.id);
    db.prepare("INSERT INTO exception_runs (check_key, job, last_run_at) VALUES ('assistant_proposals', 'expire', ?)").run(new Date(T0 - 60_000).toISOString());
    const live = proposalsCheck.live!(db, new Date(T0));
    expect(live).toEqual({
      at: new Date(T0).toISOString(),
      check: 'assistant_proposals',
      schedule: 'Every 5 minutes',
      connected: true,
      last_run_at: new Date(T0 - 60_000).toISOString(),
      last_error_class: null,
      next_run_at: new Date(T0 + 240_000).toISOString(),
      checked_7d: 6,
      failed_7d: 6,
      open: 1,
      at_risk: 0,
      cleared_7d: 4,
      by_reason: {},
      by_outcome: { done: 1, failed: 1, declined: 1, expired: 1 },
      lines: [
        { id: 'proposed', label: 'Proposed', how: expect.any(String) as unknown, failing_open: 1 },
        { id: 'your_ok', label: 'Your OK', how: expect.any(String) as unknown, failing_open: 1 },
        { id: 'ran', label: 'Ran', how: expect.any(String) as unknown, failing_open: 0 },
      ],
      actions: [],
    });
    // The engine's live view answers with the check's own.
    expect(exceptionLive(db, getWorkflow(db, 'assistant_proposals')!, new Date(T0))).toEqual(live);
    void deps;
  });
});
