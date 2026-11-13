// The patient lifecycle map as a picture (FD-104, spec §6.5 "Lifecycle map"): nine boxes in three rows, one for each
// stage of the journey, with the workflows that cover it as chips under the name and the stage's population in its
// words. Pure: it builds FD-45's Flow, as buildCadenceFlow does, and every word on it is here. Rows run left to right;
// a row's last stage reaches the next row's first by an elbow through the gap, and recall loops back to appointment
// along the right margin.

import type { DemoNotice, LifecycleStage, LifecycleStageView } from '@contracts';
import { boxHeight, FONT, truncate, wrap, type Flow, type FlowChip, type FlowEdge, type FlowNode } from '../diagram/flow';
import { trafficTier } from '../model';

export const LIFECYCLE_WIDTH = 624;
/** The picture is never drawn narrower than the width at which an 11 px label is 9 px (as the cadence diagram's box). */
export const MIN_LIFECYCLE_WIDTH = Math.ceil((LIFECYCLE_WIDTH * 9) / FONT.label);

const COLS = 3;
const MARGIN = 24;
const NODE_W = 172;
const GAP_X = 30;
const GAP_Y = 36;
const TOP = 16;
/** Chip names are cut to fit one chip. */
const CHIP_MAX = 26;

/** What a stage's number counts, after the number: a stage the mirror cannot fill reads "—" instead. */
export const COUNT_WORDS: Readonly<Record<LifecycleStage, string>> = {
  confirmation: 'to confirm',
  pre_visit: 'this week',
  appointment: 'today',
  post_visit: 'just seen',
  treatment: 'to schedule',
  recall: 'due',
  reactivation: 'dormant',
  review: 'to ask',
  ar: 'past 30 days',
};

export const NOT_COVERED = 'Not covered';

/** "Recall · 214 due", or "Recall · —" when the mirror holds no patients. */
export function stageWords(s: Pick<LifecycleStageView, 'key' | 'label' | 'patients'>): string {
  return s.patients === null ? `${s.label} · —` : `${s.label} · ${s.patients} ${COUNT_WORDS[s.key]}`;
}

/** A stage's chips: each workflow's name (accent when on, plain when off), and the warning chip when none is on. */
export function stageChips(s: LifecycleStageView): FlowChip[] {
  const chips: FlowChip[] = s.workflows.map((w) => ({ text: truncate(w.name, CHIP_MAX), tone: w.status === 'on' ? 'accent' : 'muted' }));
  if (!s.covered) chips.push({ text: NOT_COVERED, tone: 'warning' });
  return chips;
}

/** "2 active · 40 sent · 6 booked in 7 days": one workflow's line under a stage. */
export function workflowLine(w: LifecycleStageView['workflows'][number]): string {
  return `${w.active} active · ${w.sent_7d} sent · ${w.booked_7d} booked in 7 days`;
}

/** The stage's sends in the last 7 days: what its outgoing edge's speed reads. */
export const sentIn7Days = (s: LifecycleStageView): number => s.workflows.reduce((n, w) => n + w.sent_7d, 0);

export function buildLifecycleFlow(stages: readonly LifecycleStageView[]): Flow {
  const textW = NODE_W - 34;
  const rows = Math.ceil(stages.length / COLS);
  // A row's boxes share one height, the tallest's, so the rows read as rows.
  const heights: number[] = [];
  const cells = stages.map((s) => ({ s, label: wrap(stageWords(s), textW, FONT.label, 2), chips: stageChips(s) }));
  for (let r = 0; r < rows; r++) {
    heights.push(Math.max(...cells.slice(r * COLS, (r + 1) * COLS).map((c) => boxHeight(c.label.length, c.chips, NODE_W))));
  }
  const rowY: number[] = [];
  let y = TOP;
  for (const h of heights) {
    rowY.push(y);
    y += h + GAP_Y;
  }
  const height = y - GAP_Y + TOP;

  const place = (i: number): { x: number; y: number; h: number } => ({ x: MARGIN + (i % COLS) * (NODE_W + GAP_X), y: rowY[Math.floor(i / COLS)] ?? 0, h: heights[Math.floor(i / COLS)] ?? 0 });
  const nodes: FlowNode[] = cells.map((c, i) => {
    const p = place(i);
    return { kind: 'task', id: c.s.key, x: p.x, y: p.y, w: NODE_W, h: p.h, label: c.label, sub: [], look: 'setting', chips: c.chips, selectable: true };
  });

  const edges: FlowEdge[] = [];
  const traffic = (i: number): { traffic: 0 | 1 | 2 | 3 } => ({ traffic: trafficTier(sentIn7Days(cells[i]!.s)) });
  for (let i = 0; i + 1 < cells.length; i++) {
    const a = place(i);
    const b = place(i + 1);
    const id = `e:${cells[i]!.s.key}-${cells[i + 1]!.s.key}`;
    if (Math.floor(i / COLS) === Math.floor((i + 1) / COLS)) {
      edges.push({ id, points: [[a.x + NODE_W, a.y + a.h / 2], [b.x, b.y + b.h / 2]], ...traffic(i) });
    } else {
      // The row's last box to the next row's first: down into the gap, back along it, down into the box.
      const gapY = a.y + a.h + GAP_Y / 2;
      edges.push({ id, points: [[a.x + NODE_W - 30, a.y + a.h], [a.x + NODE_W - 30, gapY], [b.x + 30, gapY], [b.x + 30, b.y]], ...traffic(i) });
    }
  }
  // Recall brings a patient back to a visit: out of its right side, up the margin and into appointment's right side.
  const from = cells.findIndex((c) => c.s.key === 'recall');
  const to = cells.findIndex((c) => c.s.key === 'appointment');
  if (from >= 0 && to >= 0) {
    const a = place(from);
    const b = place(to);
    const lane = LIFECYCLE_WIDTH - MARGIN / 2;
    edges.push({ id: 'e:recall-appointment', points: [[a.x + NODE_W, a.y + a.h / 2], [lane, a.y + a.h / 2], [lane, b.y + b.h / 2], [b.x + NODE_W, b.y + b.h / 2]], ...traffic(from) });
  }
  return { width: LIFECYCLE_WIDTH, height, lanes: [], nodes, edges, requiredCount: 0 };
}

/** The picture in words, for a screen reader (the SVG's label). */
export function lifecycleLabel(stages: readonly LifecycleStageView[]): string {
  const gaps = stages.filter((s) => !s.covered).map((s) => s.label);
  const covered = gaps.length === 0 ? 'every stage has a workflow switched on' : `${gaps.join(', ')} ${gaps.length === 1 ? 'has' : 'have'} no workflow switched on`;
  return `The patient journey: ${stages.map((s) => s.label).join(', ')}; recall brings patients back to an appointment. ${covered[0]?.toUpperCase()}${covered.slice(1)}.`;
}

/** The lifecycle map's note: the route's own `demo` field, which counts the 7 days its figures cover. */
export const lifecycleNotice = (res: { demo: DemoNotice | null }): DemoNotice | null => res.demo;
