import { describe, expect, it } from 'vitest';
import { byEpisode, fakeContext, planAll, threadOf } from './fake-context.js';
import type { HistoryAction } from './types.js';
import { workflowsPart } from './workflows.js';

// The workflows part (FD-78 Part 2).

type Row = Extract<HistoryAction, { kind: 'row' }>;
const ctx = fakeContext();
const all = planAll(ctx, workflowsPart).flatMap((d) => d.actions);
const rows = (table: string): Row[] => all.filter((a): a is Row => a.kind === 'row' && a.table === table);

describe('the workflows planner', () => {
  it('every run ended', () => {
    const runs = rows('workflow_runs');
    const steps = rows('workflow_run_steps');
    expect(runs.length).toBeGreaterThan(1500);
    const refs = new Set<string>();
    const workflowIds = new Set(ctx.workflows.filter((w) => w.kind !== null && w.kind !== 'speed_to_lead').map((w) => w.id));
    for (const r of runs) {
      // ended: a state a run cannot leave, a reason, and a time
      expect(['completed', 'exited'], r.episode).toContain(r.values.state);
      expect(r.values.exit_reason, r.episode).not.toBeNull();
      expect(r.values.state === 'completed' ? r.values.exit_reason === 'exhausted' : r.values.exit_reason !== 'exhausted', r.episode).toBe(true);
      expect(r.values.ended_at, r.episode).not.toBeNull();
      expect(r.values.next_due_at).toBeNull();
      expect(r.values.next_step_id).toBeNull();
      expect(r.values.claimed_by).toBeNull();
      // a reference that never meets a live enrolment, and never repeats
      expect(r.values.audience_ref).toMatch(/^demo:\d+$/);
      expect(refs.has(r.values.audience_ref as string)).toBe(false);
      refs.add(r.values.audience_ref as string);
      expect(workflowIds.has(r.values.workflow_id as number)).toBe(true);
      expect(Date.parse(r.values.ended_at as string)).toBeGreaterThanOrEqual(Date.parse(r.values.last_sent_at as string));
      // one step, sent, on the channel the run's patient allows, with its own reference
      const step = steps.filter((s) => s.episode === r.episode);
      expect(step.length, r.episode).toBe(1);
      expect(step[0]?.values).toMatchObject({ outcome: 'sent', attempt: 1, step_id: 's1' });
      expect(step[0]?.values.at).toBe(r.values.last_sent_at);
      expect(step[0]?.values.version).toBe(ctx.workflows.find((w) => w.id === r.values.workflow_id)?.version);
    }
    expect(new Set(steps.map((s) => s.values.client_ref)).size).toBe(steps.length);
    // a goal met names its reference: the appointment a booking made
    const bookingIds = new Set(ctx.bookings.map((b) => b.appointment_id));
    const goals = runs.filter((r) => r.values.goal_ref !== null);
    expect(goals.length).toBeGreaterThan(20);
    for (const r of goals) {
      expect(bookingIds.has(r.values.goal_ref as string)).toBe(true);
      expect(r.values.exit_reason).toBe('booked');
    }
    // every kind of end appears; a send nobody answered leaves no thread, an answered one does
    expect(new Set(runs.map((r) => r.values.exit_reason))).toEqual(new Set(['exhausted', 'replied', 'booked']));
    for (const list of byEpisode(all).values()) {
      const replied = list.find((a) => a.kind === 'row' && a.table === 'workflow_runs') as Row;
      const answered = replied.values.exit_reason === 'replied' || replied.values.exit_reason === 'booked';
      expect(threadOf(list) !== null, replied.episode).toBe(answered);
      if (answered) expect(list.some((a) => a.kind === 'resolve'), 'an answered send ends resolved').toBe(true);
    }
  });

  it('sends only in open hours, and plans none on a closed day', () => {
    for (const r of rows('workflow_run_steps')) {
      const at = new Date(r.values.at as string);
      const local = new Date(at.getTime() - 7 * 3_600_000);
      const minutes = local.getUTCHours() * 60 + local.getUTCMinutes();
      expect([0, 6]).not.toContain(local.getUTCDay());
      expect(minutes).toBeGreaterThanOrEqual(7 * 60 + 30);
      expect(minutes).toBeLessThan(16 * 60 + 30);
    }
  });
});
