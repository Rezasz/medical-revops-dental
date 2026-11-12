import type { WorkflowDetail } from '@contracts';
import type { FlowNode } from '../workflows/diagram/flow';
import { describe, expect, it } from 'vitest';
import { failing, DETAIL, LIVE, SOURCES } from './fixtures';
import { buildReportFlow, reportDiagramLabel, scheduleLabel } from './reportFlow';

const NOW = new Date('2026-11-11T11:50:00.000Z'); // 04:50 the practice day: next run in 2h 10m
const node = (nodes: FlowNode[], id: string): FlowNode => {
  const n = nodes.find((x) => x.id === id);
  if (!n) throw new Error(`no node ${id}`);
  return n;
};
const chipsOf = (n: FlowNode): string[] => ('chips' in n && n.chips ? n.chips.map((c) => `${c.tone}:${c.text}`) : []);
const textOf = (n: FlowNode): string => ('label' in n ? [...n.label, ...('sub' in n ? n.sub : [])].join(' | ') : '');

describe('the report diagram', () => {
  it('sources become chips with their state; push dimmed when off', () => {
    const f = buildReportFlow(DETAIL, { ...LIVE, last: { ...LIVE.last!, sources: failing('waitlist') } }, NOW);
    expect(chipsOf(node(f.nodes, 'gather'))).toEqual([
      'success:✓ Patient schedule',
      'success:✓ Insurance checks',
      'success:✓ Open chair time',
      'danger:✗ Waitlist',
      'success:✓ Clinical notes',
      'success:✓ Open items',
    ]);
    // Push on: drawn as it is. Push off (the unsaved value): the same box, dimmed, and it says so.
    const on = node(f.nodes, 'push');
    expect(on).not.toHaveProperty('dim', true);
    expect(textOf(on)).toContain('Push to Front Office');
    const off = buildReportFlow(DETAIL, LIVE, NOW, { push: 'off' });
    expect(node(off.nodes, 'push')).toHaveProperty('dim', true);
    expect(textOf(node(off.nodes, 'push'))).toContain('Push to Front Office');
    expect(chipsOf(node(off.nodes, 'push'))).toEqual(['muted:Off']);
    // The Today card is never dimmed.
    expect(node(off.nodes, 'today')).not.toHaveProperty('dim', true);
  });

  it('the schedule box reads the unsaved values; the next run shows only for the saved ones, and pulses in the last ten minutes', () => {
    const saved = buildReportFlow(DETAIL, LIVE, NOW);
    expect(textOf(node(saved.nodes, 'schedule'))).toBe('07:00 · Mon–Fri | Next in 2h 10m');
    expect(node(saved.nodes, 'schedule')).not.toHaveProperty('pulse');
    const draft = buildReportFlow(DETAIL, LIVE, NOW, { at: '07:15', days: ['mon', 'wed', 'fri'] });
    expect(textOf(node(draft.nodes, 'schedule'))).toBe('07:15 · Mon, Wed, Fri | Unsaved change');
    expect(buildReportFlow(DETAIL, LIVE, new Date('2026-11-11T13:55:00.000Z')).nodes.find((n) => n.id === 'schedule')).toHaveProperty('pulse', true);
    expect(buildReportFlow(DETAIL, { ...LIVE, next_at: null }, NOW).nodes.find((n) => n.id === 'schedule')).not.toHaveProperty('pulse');
    expect(textOf(node(buildReportFlow(DETAIL, { ...LIVE, next_at: null }, NOW).nodes, 'schedule'))).toBe('07:00 · Mon–Fri');
  });

  it('the schedule in words: a run of three days is a range, fewer are listed', () => {
    expect(scheduleLabel('07:00', ['mon', 'tue', 'wed', 'thu', 'fri'])).toBe('07:00 · Mon–Fri');
    expect(scheduleLabel('07:00', ['mon', 'tue'])).toBe('07:00 · Mon, Tue');
    expect(scheduleLabel('07:00', ['sat'])).toBe('07:00 · Sat');
    expect(scheduleLabel('07:00', ['mon', 'wed', 'thu', 'fri', 'sat'])).toBe('07:00 · Mon, Wed–Sat');
    expect(scheduleLabel('07:00', [])).toBe('07:00 · no days');
  });

  it('who reads it: the team by name, else its key, and admins for a report with no team; a guard box says nobody is contacted', () => {
    const f = buildReportFlow(DETAIL, LIVE, NOW);
    expect(textOf(node(f.nodes, 'readers'))).toContain('Front Office');
    expect(textOf(node(buildReportFlow(DETAIL, LIVE, NOW, { team_key: 'billing' }).nodes, 'push'))).toContain('Push to Billing');
    expect(textOf(node(buildReportFlow(DETAIL, LIVE, NOW, { team_key: 'gone' }).nodes, 'readers'))).toContain('gone');
    const admins = buildReportFlow({ ...DETAIL, settings: { at: '07:00', days: ['mon'], push: 'on' } } as WorkflowDetail, LIVE, NOW, { team_key: null });
    expect(textOf(node(admins.nodes, 'readers'))).toContain('Admins');
    expect(textOf(node(admins.nodes, 'push'))).toContain('Push to admins');
    expect(textOf(node(f.nodes, 'guard')).replace(/ \| /g, ' ')).toContain('No patient is contacted');
    expect(node(f.nodes, 'readers')).toMatchObject({ look: 'person' });
    expect(node(f.nodes, 'guard')).toMatchObject({ look: 'shared' });
  });

  it('with no live yet the boxes draw with no counts and no next run', () => {
    const f = buildReportFlow(DETAIL, null, NOW);
    expect(chipsOf(node(f.nodes, 'gather'))).toEqual([]);
    expect(textOf(node(f.nodes, 'schedule'))).toBe('07:00 · Mon–Fri');
    expect(f.nodes.map((n) => n.id)).toEqual(['schedule', 'gather', 'rank', 'today', 'push', 'guard', 'readers']);
    // A run that never happened reads no source states, even when the last run is null in a live answer.
    expect(chipsOf(node(buildReportFlow(DETAIL, { ...LIVE, last: null }, NOW).nodes, 'gather'))).toEqual([]);
  });

  it('every box is inside the picture and every lane follows the one before it', () => {
    const f = buildReportFlow(DETAIL, { ...LIVE, last: { ...LIVE.last!, sources: SOURCES } }, NOW);
    for (const n of f.nodes) {
      if (n.kind === 'task') {
        expect(n.x, n.id).toBeGreaterThanOrEqual(0);
        expect(n.x + n.w, n.id).toBeLessThanOrEqual(f.width);
        expect(n.y + n.h, n.id).toBeLessThanOrEqual(f.height);
      }
    }
    let end = 0;
    for (const l of f.lanes) {
      expect(l.y, l.id).toBe(end);
      end = l.y + l.h;
    }
    expect(end).toBe(f.height);
    expect(f.lanes.map((l) => l.title)).toEqual(['Schedule', 'Gather', 'Rank', 'Deliver', 'Read by']);
  });

  it('the picture in words names the report, when it runs and who reads it', () => {
    expect(reportDiagramLabel(DETAIL, LIVE)).toBe('How Morning huddle works: it is prepared at 07:00 · Mon–Fri, read by Front Office, and nobody is contacted.');
  });
});
