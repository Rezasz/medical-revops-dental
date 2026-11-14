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
    const goals = runs.filter((r) => r.values.goal_ref !== null && r.values.goal === 'booked');
    expect(goals.length).toBeGreaterThan(20);
    for (const r of goals) {
      expect(bookingIds.has(r.values.goal_ref as string)).toBe(true);
      expect(r.values.exit_reason).toBe('booked');
    }
    // every kind of end appears; a send nobody answered leaves no thread, an answered one does
    expect(new Set(runs.map((r) => r.values.exit_reason))).toEqual(new Set(['exhausted', 'replied', 'booked', 'review_left']));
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

  it("a share of the history's review requests reach review_left, each before the anchor", () => {
    const reviewId = ctx.workflows.find((w) => w.kind === 'review')?.id;
    const reviews = rows('workflow_runs').filter((r) => r.values.workflow_id === reviewId);
    expect(reviews.length, 'review requests').toBeGreaterThan(300);
    const left = reviews.filter((r) => r.values.goal_at !== null);
    // 15 % of the sends, within a band a draw of this size keeps to
    expect(left.length / reviews.length, `${left.length} of ${reviews.length}`).toBeGreaterThanOrEqual(0.1);
    expect(left.length / reviews.length, `${left.length} of ${reviews.length}`).toBeLessThanOrEqual(0.2);
    for (const r of left) {
      // as a live run's goal is recorded (workflows/runs.ts reachGoal): the goal, a reference to the review, and the time it was met
      expect(r.values.goal, r.episode).toBe('review_left');
      expect(r.values.goal_ref, r.episode).toMatch(/^review:\d+$/);
      const goalAt = Date.parse(r.values.goal_at as string);
      expect(goalAt, `${r.episode} after the send`).toBeGreaterThan(Date.parse(r.values.last_sent_at as string));
      expect(goalAt, `${r.episode} before the anchor`).toBeLessThan(ctx.anchor.getTime());
    }
    // A run with no goal_at has no goal reference, and only review runs carry a review goal
    for (const r of rows('workflow_runs')) {
      if (r.values.goal_at === null) expect(r.values.goal_ref, r.episode).toBeNull();
      if (r.values.goal === 'review_left' && r.values.goal_at !== null) expect(r.values.workflow_id, r.episode).toBe(reviewId);
    }
    // The draw is the seed's: a second plan of a context from the same seed marks the same runs
    const again = planAll(fakeContext(), workflowsPart)
      .flatMap((d) => d.actions)
      .filter((a): a is Row => a.kind === 'row' && a.table === 'workflow_runs' && a.values.workflow_id === reviewId && a.values.goal_at !== null);
    expect(again.map((r) => [r.episode, r.values.goal_at])).toEqual(left.map((r) => [r.episode, r.values.goal_at]));
  });
});
