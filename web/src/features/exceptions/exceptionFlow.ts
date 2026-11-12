// An exception workflow as a picture (spec §6.5 pattern 3, "Diagrams"): when the check runs, what it gathers, the
// checklist's lines, then the fork where a failure goes to a person's queue and a pass is recorded, and the actions a
// person can take. Pure: it builds the renderer's Flow (workflows/diagram/flow.ts) from the workflow and its live
// counts alone, so a check added later draws without web code. Lanes stack top to bottom; every y follows the one
// before it. Not-yet-live draws the same boxes with no counts.

import type { ExceptionLive, WorkflowDetail } from '@contracts';
import {
  boxHeight,
  chipsHeight,
  END_CHIPS_W,
  EVENT_RADIUS,
  FONT,
  MARK_X,
  wrap,
  type Flow,
  type FlowChip,
  type FlowEdge,
  type FlowLane,
  type FlowNode,
  type NodeLook,
} from '../workflows/diagram/flow';
import { trafficTier, type DrawerInfo } from '../workflows/model';

export const EXCEPTION_WIDTH = 560;

const LANE_GAP = 14;
const STEP_GAP = 28;
const SPINE_X = MARK_X + 8;
const SPINE_W = 292;
/** Every arrow down the spine runs on this x, inside every spine box. */
const RAIL_X = SPINE_X + SPINE_W / 2;
const CLEAR_X = 130;
const QUEUE_X = 250;
const QUEUE_W = 290;
const QUEUE_CX = QUEUE_X + QUEUE_W / 2;
const ACT_X = 272;
const ACT_W = 268;
/** The actions hang off a trunk on the queue box's left, one branch each, like a file tree. */
const TRUNK_X = 258;

/** The live answer, when it is for this check: one for another check (a page that changed under it) is not drawn. */
const liveOf = (check: string, live: ExceptionLive | null): ExceptionLive | null => (live !== null && live.check === check ? live : null);

/** The queue's team: its name, else its key; null when the settings name none. */
function teamOf(wf: WorkflowDetail): string | null {
  const key = wf.pattern === 'cadence' ? null : wf.settings['team_key'];
  return typeof key === 'string' ? (wf.teams.find((t) => t.key === key)?.name ?? key) : null;
}

const queueWord = (wf: WorkflowDetail): string => {
  const team = teamOf(wf);
  return team ? `${team} queue` : 'queue';
};

export function buildExceptionFlow(check: string, wf: WorkflowDetail, liveIn: ExceptionLive | null): Flow {
  const live = liveOf(check, liveIn);
  const nodes: FlowNode[] = [];
  const edges: FlowEdge[] = [];
  const lanes: FlowLane[] = [];
  const chip = (text: string, tone: FlowChip['tone']): FlowChip => ({ text, tone });
  const lane = (id: string, title: string, top: number, bottom: number, tone: FlowLane['tone']): number => {
    lanes.push({ id, title, y: top, h: bottom - top, tone });
    return bottom;
  };
  const tier = live ? trafficTier(live.checked_7d) : 0;
  const traffic = tier > 0 ? { traffic: tier } : {};
  /** A rectangular node: its height comes from its text and chips, so nothing is drawn past its box. */
  const box = (
    id: string,
    x: number,
    y: number,
    w: number,
    look: NodeLook,
    label: string[],
    sub: string[],
    extra: { chips?: FlowChip[]; pulse?: boolean; selectable?: boolean; minH?: number } = {},
  ): number => {
    const h = boxHeight(label.length + sub.length, extra.chips, w, extra.minH);
    nodes.push({
      kind: 'task', id, x, y, w, h, label, sub, look,
      ...(extra.chips && extra.chips.length > 0 ? { chips: extra.chips } : {}),
      ...(extra.pulse ? { pulse: true } : {}),
      ...(extra.selectable ? { selectable: true } : {}),
    });
    return h;
  };

  // Lane 1, Trigger: when the check runs, in the engine's words.
  let top = 0;
  const startY = 26;
  const textW = EXCEPTION_WIDTH - (RAIL_X + EVENT_RADIUS + 6) - 12;
  const triggerLabel = live ? wrap(live.schedule, textW, FONT.sub, 2).filter(Boolean) : ['Schedule shows with live counts'];
  nodes.push({ kind: 'start', id: 'trigger', x: RAIL_X, y: startY, label: triggerLabel, look: 'setting' });
  top = lane('lane-trigger', 'Trigger', top, startY + Math.max(EVENT_RADIUS, (triggerLabel.length - 1) * 11 + 8) + LANE_GAP, 'accent-2');

  // Lane 2, Gather: what the check reads through its connector, and whether there is one.
  const gatherY = top + LANE_GAP;
  const gatherChips = live ? [chip(live.connected ? 'Connected' : 'Not connected', live.connected ? 'success' : 'warning')] : [];
  const gatherH = box('gather', SPINE_X, gatherY, SPINE_W, 'shared', ['Gather'], wrap('what the check needs, through its connector', SPINE_W - 16, FONT.sub, 2), { chips: gatherChips });
  edges.push({ id: 'e:trigger-gather', points: [[RAIL_X, startY + EVENT_RADIUS], [RAIL_X, gatherY]], ...traffic });
  top = lane('lane-gather', 'Gather', top, gatherY + gatherH + LANE_GAP, 'accent');

  // Lane 3, Checklist: one shared box per line, in the live view's order. Until there is a live view the lines are not known.
  let y = top + LANE_GAP;
  let prev = { id: 'gather', bottom: gatherY + gatherH };
  const lines = live ? live.lines : [];
  if (lines.length === 0) {
    const h = box('lines', SPINE_X, y, SPINE_W, 'shared', ['Checklist'], [live ? 'No lines to check' : 'Lines appear with live counts'], { minH: 30 });
    edges.push({ id: 'e:gather-lines', points: [[RAIL_X, prev.bottom], [RAIL_X, y]], ...traffic });
    prev = { id: 'lines', bottom: y + h };
    y += h + STEP_GAP;
  }
  for (const l of lines) {
    const id = `line:${l.id}`;
    const h = box(id, SPINE_X, y, SPINE_W, 'shared', wrap(l.label, SPINE_W - 34, FONT.label, 1), wrap(l.how, SPINE_W - 16, FONT.sub, 2), {
      chips: [chip(`${l.failing_open} failing`, l.failing_open > 0 ? 'danger' : 'muted')],
      selectable: true,
    });
    edges.push({ id: `e:${prev.id}-${l.id}`, points: [[RAIL_X, prev.bottom], [RAIL_X, y]], ...traffic });
    prev = { id: l.id, bottom: y + h };
    y += h + STEP_GAP;
  }
  const lastBottom = prev.bottom;
  top = lane('lane-checklist', 'Checklist', top, lastBottom + LANE_GAP, 'accent');

  // Lane 4, the fork: all clear is recorded; a failure waits in the team's queue, in a person's box.
  const midY = top + 10;
  const rowY = top + 34;
  const clearChips = live ? [chip(`${live.cleared_7d} cleared`, 'success')] : [];
  const clearLabel = ['All clear → recorded'];
  nodes.push({ kind: 'end', id: 'clear', x: CLEAR_X, y: rowY + EVENT_RADIUS, label: clearLabel, tone: 'won', look: 'shared', ...(clearChips.length > 0 ? { chips: clearChips } : {}) });
  const clearBottom = rowY + EVENT_RADIUS + EVENT_RADIUS + 12 + (clearLabel.length - 1) * 11 + 9 + chipsHeight(clearChips, END_CHIPS_W);
  const queueChips: FlowChip[] = live
    ? [chip(`${live.open} open`, live.open > 0 ? 'warning' : 'muted'), ...(live.at_risk > 0 ? [chip(`${live.at_risk} at risk`, 'danger')] : [])]
    : [];
  const queueH = box('queue', QUEUE_X, rowY, QUEUE_W, 'person', wrap(`Failure → ${queueWord(wf)}`, QUEUE_W - 34, FONT.label, 2), ['a person works each item'], {
    chips: queueChips,
    selectable: true,
    ...(live && live.at_risk > 0 ? { pulse: true } : {}),
  });
  edges.push({ id: 'e:fork-clear', points: [[RAIL_X, lastBottom], [RAIL_X, midY], [CLEAR_X, midY], [CLEAR_X, rowY]], ...traffic });
  edges.push({ id: 'e:fork-queue', points: [[RAIL_X, midY], [QUEUE_CX, midY], [QUEUE_CX, rowY]], ...traffic });
  top = lane('lane-fork', 'Outcome', top, Math.max(rowY + queueH, clearBottom) + LANE_GAP, 'warning');
  const queueBottom = rowY + queueH;

  // Lane 5, Actions: what a person can do with an item, from the check's own list, in its order. No actions, no lane.
  const actions = live ? live.actions : [];
  if (actions.length > 0) {
    let ay = top + LANE_GAP;
    for (const a of actions) {
      const h = box(`act:${a.name}`, ACT_X, ay, ACT_W, 'setting', wrap(a.label, ACT_W - 34, FONT.label, 1), [], { minH: 30 });
      const mid = ay + h / 2;
      edges.push({ id: `e:act:${a.name}`, points: [[TRUNK_X, queueBottom], [TRUNK_X, mid], [ACT_X, mid]] });
      ay += h + 8;
    }
    top = lane('lane-actions', 'Actions', top, ay - 8 + LANE_GAP, 'accent-2');
  }

  return { width: EXCEPTION_WIDTH, height: top, lanes, nodes, edges, requiredCount: 0 };
}

/** The list a click on a node opens: every open item of the check, for the queue and for a line alike. The API has no per-line filter. */
export function exceptionNodeQuery(check: string, nodeId: string): { check: string; state: 'open' } | null {
  return nodeId === 'queue' || nodeId.startsWith('line:') ? { check, state: 'open' } : null;
}

/** What the drawer says about a box, or null for one with no drawer (or a line the live view no longer has). */
export function exceptionDrawerInfo(nodeId: string, wf: WorkflowDetail, liveIn: ExceptionLive | null): DrawerInfo | null {
  const live = liveOf(wf.key, liveIn);
  if (nodeId === 'queue') {
    const team = teamOf(wf);
    const lines = live ? [live.at_risk > 0 ? `${live.open} open, ${live.at_risk} at risk of missing their reply time` : `${live.open} open`] : [];
    return { title: team ? `${team} queue` : 'Queue', heading: 'Open items', lines, exclusions: null };
  }
  if (nodeId.startsWith('line:')) {
    const line = live?.lines.find((l) => `line:${l.id}` === nodeId);
    return line ? { title: line.label, heading: 'Open items', lines: [line.how, `${line.failing_open} failing`], exclusions: null } : null;
  }
  return null;
}

/** The picture in words, for a screen reader (the SVG's label). */
export function exceptionDiagramLabel(wf: WorkflowDetail, liveIn: ExceptionLive | null): string {
  const live = liveOf(wf.key, liveIn);
  const when = live ? live.schedule.charAt(0).toLowerCase() + live.schedule.slice(1) : 'on its schedule';
  const n = live?.lines.length ?? 0;
  const checks = n > 0 ? `, checks ${n} ${n === 1 ? 'thing' : 'things'}` : '';
  return `How ${wf.name} works: it runs ${when}${checks}, and sends failures to the ${queueWord(wf)}.`;
}

/** A string that changes when the people in the queue may have changed, so an open drawer reloads then and not before. */
export function exceptionStamp(live: ExceptionLive | null): string {
  return live ? `${live.open}|${live.at_risk}|${live.lines.map((l) => l.failing_open).join(',')}` : '';
}
