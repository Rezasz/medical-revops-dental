import { describe, expect, it } from 'vitest';
import type { CadenceStep } from '../contracts.js';
import { DEFAULT_PRACTICE_PROFILE } from '../practice/profile.js';
import { catchUp, nextStep, stepDueAt } from './plan.js';

const profile = DEFAULT_PRACTICE_PROFILE;
const msg = (id: string, timing: CadenceStep['timing']): CadenceStep => ({ id, timing, kind: 'message', channel: 'sms', template: 'Hi. STOP to opt out.' });
const task = (id: string, timing: CadenceStep['timing']): CadenceStep => ({ id, timing, kind: 'task', team_key: 'front_office', title: 'Call' });
const iso = (d: Date | null | undefined): string | null => d?.toISOString() ?? null;
const DAY = 86_400_000;

describe('cadence plan', () => {
  it('a day step is due at anchor + day at its time in practice time; an hours step from the instant', () => {
    // Phoenix is UTC-7 all year: 10:00 there is 17:00Z.
    expect(iso(stepDueAt(msg('s1', { day: 0 }), '2026-11-10', profile))).toBe('2026-11-10T17:00:00.000Z');
    expect(iso(stepDueAt(msg('s1', { day: -14, at: '08:30' }), '2026-11-10', profile))).toBe('2026-10-27T15:30:00.000Z');
    expect(iso(stepDueAt(msg('s1', { day: 3 }), '2026-11-10T22:00:00.000Z', profile))).toBe('2026-11-13T17:00:00.000Z');
    expect(iso(stepDueAt(msg('s1', { hours: 2 }), '2026-11-10T22:15:00.000Z', profile))).toBe('2026-11-11T00:15:00.000Z');
    expect(iso(stepDueAt(msg('s1', { hours: 0 }), '2026-11-10T22:15:00.000Z', profile))).toBe('2026-11-10T22:15:00.000Z');
  });

  it('catch-up starts at the first step due within 7 days, else the last message step, never a task', () => {
    const steps = [msg('s1', { day: 0 }), msg('s2', { day: 5 }), msg('s3', { day: 9 }), task('s4', { day: 30 })];
    const now = new Date('2026-11-20T18:00:00.000Z');
    // Anchor 2026-11-10: s1 is 10 days old, s2 5 days old (within 7): start at s2, s1 counted as passed.
    const a = catchUp(steps, null, '2026-11-10', { now, lastSentAt: null, lastInboundAt: null, profile });
    expect(a).toEqual({ step_id: 's2', due_at: new Date('2026-11-15T17:00:00.000Z'), passed_offset: 600 });
    // A fresh anchor starts at the first step.
    expect(catchUp(steps, null, '2026-11-20', { now, lastSentAt: null, lastInboundAt: null, profile })?.step_id).toBe('s1');
    // Every step older than 7 days: the last message step (s3), never the task s4 after it.
    const old = [msg('s1', { day: 0 }), msg('s2', { day: 5 }), msg('s3', { day: 9 }), task('s4', { day: 10 })];
    const b = catchUp(old, null, '2026-09-01', { now, lastSentAt: null, lastInboundAt: null, profile });
    expect(b?.step_id).toBe('s3');
    expect(b?.passed_offset).toBe(5 * 1440 + 600);
    // Only tasks, all old: nothing to start.
    expect(catchUp([task('s1', { day: 0 })], null, '2026-09-01', { now, lastSentAt: null, lastInboundAt: null, profile })).toBeNull();
  });

  it('the next step waits 3 days (24 hours for instant anchors) after a send and after an inbound', () => {
    const steps = [msg('s1', { day: 0 }), msg('s2', { day: 1 })];
    const now = new Date('2026-11-10T18:00:00.000Z');
    const sent = new Date('2026-11-10T17:00:00.000Z');
    const p = { now, lastSentAt: sent, lastInboundAt: null, profile };
    expect(nextStep(steps, 600, '2026-11-10', p)).toEqual({ step_id: 's2', due_at: new Date(sent.getTime() + 3 * DAY) });
    const inbound = new Date('2026-11-12T01:00:00.000Z');
    expect(nextStep(steps, 600, '2026-11-10', { ...p, lastInboundAt: inbound })?.due_at).toEqual(new Date(inbound.getTime() + 3 * DAY));
    const hourly = [msg('s1', { hours: 0 }), msg('s2', { hours: 2 })];
    const anchor = '2026-11-10T17:00:00.000Z';
    expect(nextStep(hourly, 0, anchor, p)?.due_at).toEqual(new Date(sent.getTime() + DAY));
    expect(nextStep(hourly, 0, anchor, { ...p, lastSentAt: null })?.due_at).toEqual(new Date('2026-11-10T19:00:00.000Z'));
    // Past the last step: nothing.
    expect(nextStep(steps, 1440 + 600, '2026-11-10', p)).toBeNull();
  });

  it('an edit re-plans by the last offset and never repeats a step id', () => {
    const now = new Date('2026-11-10T18:00:00.000Z');
    const p = { now, lastSentAt: null, lastInboundAt: null, profile };
    // s1 (day 0) was sent; the edit moves s1 to day 5 and adds s3 at day 4.
    const edited = [msg('s3', { day: 4 }), msg('s1', { day: 5 }), msg('s2', { day: 7 })];
    expect(nextStep(edited, 600, '2026-11-10', { ...p, done: ['s1'] })?.step_id).toBe('s3');
    expect(nextStep(edited, 4 * 1440 + 600, '2026-11-10', { ...p, done: ['s1', 's3'] })?.step_id).toBe('s2');
    // Without done the moved s1 would come back: done keeps it out.
    expect(nextStep(edited, 4 * 1440 + 600, '2026-11-10', p)?.step_id).toBe('s1');
  });
});
