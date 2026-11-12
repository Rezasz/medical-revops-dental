import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addCrmPatient, freezeClock, makeDeps, seedAgent, type TestDeps, type TmpDb } from '../../test/helpers.js';
import type { ConversationRow, SessionUser } from '../contracts.js';
import { getConversation, listEvents, openOperationsItem } from '../conversations/core.js';
import { createTeam } from '../conversations/teams.js';
import { eligibilityCheck } from './eligibility.js';
import { runAction } from './run.js';
import { claimAction, getCheck, raiseException, upsertCheck } from './store.js';

// Tuesday 2026-11-10 10:00 practice time; the visit is Wednesday 08:00.
const NOW = '2026-11-10T17:00:00.000Z';
const VISIT = new Date('2026-11-11T15:00:00.000Z');
const ENGINE = { kind: 'workflow', key: 'eligibility' } as const;

let made: { deps: TestDeps; tmp: TmpDb };
let restore: () => void;
let user: SessionUser;
let staffId: number;
beforeEach(() => {
  restore = freezeClock(NOW);
  made = makeDeps();
  const { db } = made.deps;
  createTeam(db, { key: 'billing', name: 'Billing' });
  addCrmPatient(db, { id: 'p_x1' });
  staffId = seedAgent(db, { first_name: 'Oriel', last_name: 'Quast', role: 'staff' }).id;
  user = { kind: 'staff', staff_id: staffId, role: 'staff' };
});
afterEach(async () => {
  await made.deps.connectors.close();
  made.tmp.cleanup();
  restore();
});

function failure(): { item: ConversationRow; rowId: number } {
  const { db } = made.deps;
  const row = upsertCheck(db, {
    check_key: 'eligibility',
    ref: 'appt:a1',
    patient_id: 'p_x1',
    appointment_id: 'a1',
    state: 'failed',
    reason: 'inactive',
    due_at: VISIT.toISOString(),
    data: { status: 'inactive', subscriber: false, freq: [], line: 'active' },
  });
  const item = raiseException(db, eligibilityCheck, row, { title: 'Coverage inactive · visit Wed, Nov 11 at 8:00 AM', team_key: 'billing', visitStart: VISIT }, ENGINE, new Date(NOW));
  return { item, rowId: row.id };
}
const go = (id: number, name: string, body: { input?: Record<string, unknown>; dry_run?: boolean } = {}) => runAction(made.deps, id, name, body, user, new AbortController().signal);
const audits = (): Record<string, unknown>[] => made.deps.db.prepare("SELECT actor_kind, actor_id, action, target_kind, target_id, detail FROM audit_log WHERE action = 'exception.action'").all() as never;
const eventCount = (id: number): number => listEvents(made.deps.db, id).length;

describe('running an exception action', () => {
  it('dry run previews and writes nothing', async () => {
    const { item, rowId } = failure();
    const events = eventCount(item.id);
    const res = await go(item.id, 'mark_verified', { dry_run: true });
    expect(res).toMatchObject({ ok: true, outcome: 'verified', dry_run: true });
    if (!res.ok) throw new Error('unreachable');
    expect(res.preview).toEqual([{ label: 'The item', value: 'Closes as verified' }]);
    expect(res.view).toMatchObject({ conversation_id: item.id, check: 'eligibility', resolved: false, reason: 'Coverage inactive' });
    expect(getConversation(made.deps.db, item.id)?.status).toBe('open');
    expect(getCheck(made.deps.db, 'eligibility', 'appt:a1')).toMatchObject({ state: 'failed', lease_until: null });
    expect(eventCount(item.id)).toBe(events);
    expect(audits()).toEqual([]);
    expect(rowId).toBeGreaterThan(0);
  });

  it('mark verified resolves with an event and an audit row', async () => {
    const { item } = failure();
    const res = await go(item.id, 'mark_verified');
    expect(res).toMatchObject({ ok: true, outcome: 'verified', dry_run: false });
    if (!res.ok) throw new Error('unreachable');
    expect(res.view).toMatchObject({ resolved: true, state: 'verified', actions: [] });
    expect(getConversation(made.deps.db, item.id)?.status).toBe('resolved');
    const row = getCheck(made.deps.db, 'eligibility', 'appt:a1');
    expect(row).toMatchObject({ state: 'verified', lease_until: null });

    const events = listEvents(made.deps.db, item.id).filter((e) => e.type === 'exception' && e.detail.outcome !== 'raised');
    expect(events.map((e) => ({ kind: e.actor_kind, id: e.actor_id, detail: e.detail }))).toEqual([
      { kind: 'staff', id: staffId, detail: { check: 'eligibility', action: 'mark_verified', outcome: 'verified' } },
      { kind: 'staff', id: staffId, detail: { check: 'eligibility', outcome: 'verified' } },
    ]);
    expect(audits()).toEqual([
      { actor_kind: 'staff', actor_id: staffId, action: 'exception.action', target_kind: 'exception', target_id: String(item.id), detail: JSON.stringify({ check: 'eligibility', action: 'mark_verified', outcome: 'verified' }) },
    ]);
    // The item is closed: the same click again finds nothing to work.
    expect(await go(item.id, 'mark_verified')).toMatchObject({ ok: false, error: 'not_found' });
    expect(audits()).toHaveLength(1);
  });

  it('an action outside its state is refused', async () => {
    const { item, rowId } = failure();
    const events = eventCount(item.id);
    // The row is already settled (another desk verified it a moment ago) while its item is still on screen.
    made.deps.db.prepare("UPDATE exception_checks SET state = 'verified' WHERE id = ?").run(rowId);
    for (const name of ['mark_verified', 'self_pay', 'recheck']) {
      expect(await go(item.id, name)).toMatchObject({ ok: false, error: 'state' });
      expect(await go(item.id, name, { dry_run: true })).toMatchObject({ ok: false, error: 'state' });
    }
    expect(getConversation(made.deps.db, item.id)?.status).toBe('open');
    expect(eventCount(item.id)).toBe(events);
    expect(audits()).toEqual([]);
  });

  it('refuses what is not there, what is not valid and what is already being worked', async () => {
    const { item, rowId } = failure();
    expect(await go(item.id, 'no_such_action')).toMatchObject({ ok: false, error: 'not_found' });
    expect(await go(999_999, 'mark_verified')).toMatchObject({ ok: false, error: 'not_found' });
    // An operations item of another kind is not an exception.
    const other = openOperationsItem(made.deps.db, { ops_type: 'approval', ops_ref: 'approval:x', title: 'Approve something', payload: {} }, ENGINE).conversation;
    expect(await go(other.id, 'mark_verified')).toMatchObject({ ok: false, error: 'not_found' });
    // Input is checked; the message names the field, never what was sent.
    const bad = await go(item.id, 'mark_verified', { input: { secret_value: 'Quillfeather' } });
    expect(bad).toMatchObject({ ok: false, error: 'invalid' });
    expect(JSON.stringify(bad)).not.toContain('Quillfeather');
    // A lease held by another click: busy, and nothing is done.
    expect(claimAction(made.deps.db, rowId, 60_000)).toBe(true);
    expect(await go(item.id, 'mark_verified')).toMatchObject({ ok: false, error: 'busy' });
    expect(getConversation(made.deps.db, item.id)?.status).toBe('open');
    expect(audits()).toEqual([]);
  });
});
