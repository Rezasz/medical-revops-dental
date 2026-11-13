import type { LifecycleStage, LifecycleStageView } from '@contracts';
import { describe, expect, it } from 'vitest';
import { lifecycleNotice } from './lifecycleFlow';
import type { FlowNode } from '../diagram/flow';
import { buildLifecycleFlow, LIFECYCLE_WIDTH, lifecycleLabel, stageWords, workflowLine } from './lifecycleFlow';

type W = LifecycleStageView['workflows'][number];
const wf = (key: string, name: string, status: 'on' | 'off', sent_7d = 0, pattern: W['pattern'] = 'cadence'): W => ({ key, name, pattern, status, active: 0, sent_7d, booked_7d: 0 });
const view = (key: LifecycleStage, label: string, patients: number | null, workflows: W[]): LifecycleStageView => ({ key, label, patients, workflows, covered: workflows.some((w) => w.status === 'on') });

/** Each stage's sends in 7 days sit on the edge of the tier they pin: 0, 9, 10, 49, 50, 1, 0 and 120. */
const STAGES: LifecycleStageView[] = [
  view('confirmation', 'Confirmation', 12, []),
  view('pre_visit', 'Pre-visit', 31, [wf('eligibility', 'Eligibility', 'on', 4, 'exception'), wf('prior_auth_ahcccs', 'Prior auth (AHCCCS)', 'off', 5, 'exception'), wf('va_authorization', 'VA authorization', 'off')]),
  view('appointment', 'Appointment', 18, [wf('no_show_followup', 'No-show follow-up', 'on', 10), wf('morning_huddle', 'Morning huddle', 'on', 0, 'report')]),
  view('post_visit', 'Post-visit', 9, [wf('records_requests', 'Records requests', 'on', 49, 'exception')]),
  view('treatment', 'Treatment', 44, [wf('treatment_followup', 'Treatment follow-up', 'off', 20), wf('treatment_list', 'Treatment list', 'off', 30, 'report')]),
  view('recall', 'Recall', 214, [wf('recall', 'Recall', 'on', 1)]),
  view('reactivation', 'Reactivation', 130, [wf('reactivation', 'Reactivation', 'on', 0)]),
  view('review', 'Review', 27, [wf('review_requests', 'Review requests', 'on', 120)]),
  view('ar', 'AR', 16, [wf('balance_reminders', 'Balance reminders', 'on', 0)]),
];

describe('buildLifecycleFlow', () => {
  it('nine nodes, the recall loop, chips and gaps, traffic from sends', () => {
    const f = buildLifecycleFlow(STAGES);
    const nodes = f.nodes as Extract<FlowNode, { kind: 'task' | 'send' }>[];

    // Nine boxes in the journey's order, each one a button, drawn inside the picture.
    expect(f.width).toBe(LIFECYCLE_WIDTH);
    expect(LIFECYCLE_WIDTH).toBe(624);
    expect(nodes.map((n) => n.id)).toEqual(['confirmation', 'pre_visit', 'appointment', 'post_visit', 'treatment', 'recall', 'reactivation', 'review', 'ar']);
    expect(nodes.every((n) => n.selectable === true)).toBe(true);
    for (const n of nodes) {
      expect(n.x, n.id).toBeGreaterThanOrEqual(0);
      expect(n.x + n.w, n.id).toBeLessThanOrEqual(f.width);
      expect(n.y + n.h, n.id).toBeLessThanOrEqual(f.height);
    }
    // Three rows of three, left to right.
    expect(nodes.map((n) => n.y === nodes[0]!.y)).toEqual([true, true, true, false, false, false, false, false, false]);
    expect(nodes[3]!.y).toBe(nodes[4]!.y);
    expect(nodes[6]!.y).toBe(nodes[7]!.y);
    expect(nodes[3]!.y).toBeGreaterThan(nodes[0]!.y + nodes[0]!.h);
    expect(nodes[0]!.x).toBeLessThan(nodes[1]!.x);
    expect(nodes[1]!.x).toBeLessThan(nodes[2]!.x);

    // Each box reads "{label} · {count words}".
    expect(nodes.map((n) => n.label.join(' '))).toEqual([
      'Confirmation · 12 to confirm',
      'Pre-visit · 31 this week',
      'Appointment · 18 today',
      'Post-visit · 9 just seen',
      'Treatment · 44 to schedule',
      'Recall · 214 due',
      'Reactivation · 130 dormant',
      'Review · 27 to ask',
      'AR · 16 past 30 days',
    ]);
    // An empty mirror reads a dash, never 0.
    expect(stageWords({ key: 'recall', label: 'Recall', patients: null })).toBe('Recall · —');
    expect(buildLifecycleFlow(STAGES.map((s) => ({ ...s, patients: null }))).nodes.map((n) => (n as { label: string[] }).label.join(' '))).toEqual([
      'Confirmation · —', 'Pre-visit · —', 'Appointment · —', 'Post-visit · —', 'Treatment · —', 'Recall · —', 'Reactivation · —', 'Review · —', 'AR · —',
    ]);

    // Chips: a workflow's name, accent when on and plain when off; a stage with none on gets the warning chip last.
    const chips = (id: string): [string, string][] => (nodes.find((n) => n.id === id)?.chips ?? []).map((c) => [c.text, c.tone]);
    expect(chips('confirmation')).toEqual([['Not covered', 'warning']]);
    expect(chips('pre_visit')).toEqual([['Eligibility', 'accent'], ['Prior auth (AHCCCS)', 'muted'], ['VA authorization', 'muted']]);
    expect(chips('appointment')).toEqual([['No-show follow-up', 'accent'], ['Morning huddle', 'accent']]);
    expect(chips('treatment')).toEqual([['Treatment follow-up', 'muted'], ['Treatment list', 'muted'], ['Not covered', 'warning']]);
    // Only a gap carries the warning chip.
    expect(nodes.filter((n) => n.chips?.some((c) => c.text === 'Not covered')).map((n) => n.id)).toEqual(['confirmation', 'treatment']);

    // Eight edges along the journey, in order, and the one back edge from recall into appointment.
    expect(f.edges.map((e) => e.id)).toEqual([
      'e:confirmation-pre_visit', 'e:pre_visit-appointment', 'e:appointment-post_visit', 'e:post_visit-treatment', 'e:treatment-recall',
      'e:recall-reactivation', 'e:reactivation-review', 'e:review-ar', 'e:recall-appointment',
    ]);
    const back = f.edges.find((e) => e.id === 'e:recall-appointment')!;
    const recall = nodes[5]!;
    const appointment = nodes[2]!;
    expect(back.points[0]).toEqual([recall.x + recall.w, recall.y + recall.h / 2]);
    expect(back.points.at(-1)).toEqual([appointment.x + appointment.w, appointment.y + appointment.h / 2]);
    // It runs up the margin, outside every box.
    expect(back.points[1]![0]).toBeGreaterThan(recall.x + recall.w);
    expect(back.points[1]![0]).toBeLessThan(f.width);
    // A forward edge in a row meets both boxes at their middles; the one between rows ends on the next row's box.
    const e1 = f.edges[0]!;
    expect(e1.points).toEqual([[nodes[0]!.x + nodes[0]!.w, nodes[0]!.y + nodes[0]!.h / 2], [nodes[1]!.x, nodes[1]!.y + nodes[1]!.h / 2]]);
    const turn = f.edges[2]!;
    expect(turn.points[0]![1]).toBe(nodes[2]!.y + nodes[2]!.h);
    expect(turn.points.at(-1)![1]).toBe(nodes[3]!.y);

    // Traffic is the speed of the source stage's sends in 7 days: 0 none, 1 up to 9, 2 up to 49, 3 from 50.
    expect(f.edges.map((e) => [e.id, e.traffic])).toEqual([
      ['e:confirmation-pre_visit', 0], // 0 sent
      ['e:pre_visit-appointment', 1], // 4 + 5 = 9 sent
      ['e:appointment-post_visit', 2], // 10 sent
      ['e:post_visit-treatment', 2], // 49 sent
      ['e:treatment-recall', 3], // 20 + 30 = 50 sent
      ['e:recall-reactivation', 1], // 1 sent
      ['e:reactivation-review', 0], // 0 sent
      ['e:review-ar', 3], // 120 sent
      ['e:recall-appointment', 1], // the loop leaves recall: 1 sent
    ]);

    // A workflow's line, and the picture's words for a screen reader.
    expect(workflowLine({ ...wf('recall', 'Recall', 'on'), active: 12, sent_7d: 40, booked_7d: 6 })).toBe('12 active · 40 sent · 6 booked in 7 days');
    expect(lifecycleLabel(STAGES)).toBe('The patient journey: Confirmation, Pre-visit, Appointment, Post-visit, Treatment, Recall, Reactivation, Review, AR; recall brings patients back to an appointment. Confirmation, Treatment have no workflow switched on.');
  });
});

describe('the demo-data note on the lifecycle map', () => {
  it("is the route's own demo field, or none", () => {
    const demo = { from: '2026-11-03', to: '2026-11-10', conversations: 40, calls: 20 };
    expect(lifecycleNotice({ demo })).toEqual(demo);
    expect(lifecycleNotice({ demo: null })).toBeNull();
  });
});
