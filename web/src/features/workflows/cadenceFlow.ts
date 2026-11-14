// A cadence as a picture (spec §6.5 "Diagrams"): its settings written into light boxes, the code every send passes through
// in a dark one, the person who gets what runs out in an amber one, and the live counts as chips on every box. Pure: it
// builds the renderer's Flow (diagram/flow.ts) and every word on it comes from model.ts or from here. Five lanes stack
// top to bottom; every y below follows the one before it. The steps keep the settings' array order.

import { RUN_EXIT_REASONS, type AudienceInfo, type CadenceLive, type CadenceSettings, type CadenceStep, type RunExitReason, type RunState, type StepLive } from '@contracts';
import {
  boxHeight,
  CHIP_FONT,
  chipArea,
  chipsHeight,
  END_CHIPS_W,
  EVENT_CHIPS_W,
  eventChipsTop,
  EVENT_RADIUS,
  FONT,
  MARK_X,
  truncate,
  wrap,
  type Flow,
  type FlowChip,
  type FlowEdge,
  type FlowLane,
  type FlowNode,
  type NodeLook,
} from './diagram/flow';
import { EXIT_WORDS, GOAL_WORDS, offsetMark, paramWords, samplePreview, stepKindWords, trafficTier } from './model';

export const CADENCE_WIDTH = 560;
/** The diagram is never drawn narrower than this: the width at which an 11 px label is 9 px (about 0.82 of the flow).
 *  Narrower boxes scroll sideways (LiveDiagram's DiagramBox). */
export const MIN_DIAGRAM_WIDTH = Math.ceil((CADENCE_WIDTH * 9) / FONT.label);
/** Below 768 px the box is never narrower than the width at which the smallest text, the chips and the sub lines, is 9 px. */
export const MIN_PHONE_DIAGRAM_WIDTH = Math.ceil((CADENCE_WIDTH * 9) / Math.min(FONT.sub, CHIP_FONT));

const LANE_GAP = 14;
const STEP_GAP = 28;
const SPINE_X = MARK_X + 8;
const SPINE_W = 292;
/** Every arrow down the spine runs on this x, inside every spine box. */
const RAIL_X = SPINE_X + SPINE_W / 2;
const GUTTER_X = 388;
const EXITS_X = 404;
const EXITS_W = 142;
const ASSISTANT_W = 176;
const GOAL_X = 330;
const MAX_TEXT = 90;

type Names = { teams: Record<string, string>; scenarios: Record<string, string>; practice: string };

const CHECKS_SUB = 'booked? replied? opted out? Send window, daily caps';

const firstLine = (text: string): string => text.split('\n')[0] ?? '';

/** What a step says to the patient (or to the team), for the box's second line. */
function stepText(step: CadenceStep): string {
  if (step.kind === 'task') return step.title;
  return step.kind === 'call' ? step.fallback.template : step.template;
}

/** The scenario that answers a reply: the audience's own, else the last assistant step's, else "your assistant". */
function replyTitle(s: CadenceSettings, a: AudienceInfo, names: Names): string {
  if (a.reply_scenario) return names.scenarios[a.reply_scenario] ?? a.reply_scenario;
  const last = [...s.steps].reverse().find((x) => x.kind === 'assistant');
  return last && last.kind === 'assistant' ? (names.scenarios[last.scenario_key] ?? last.scenario_key) : 'your assistant';
}

const total = (r: Partial<Record<string, number>>): number => Object.values(r).reduce<number>((a, n) => a + (n ?? 0), 0);

export function buildCadenceFlow(s: CadenceSettings, a: AudienceInfo, live: CadenceLive | null, names: Names): Flow {
  const nodes: FlowNode[] = [];
  const edges: FlowEdge[] = [];
  const lanes: FlowLane[] = [];
  const marks: { y: number; text: string }[] = [];
  const liveOf = (id: string): StepLive | undefined => live?.steps.find((x) => x.step_id === id);
  const chip = (text: string, tone: FlowChip['tone']): FlowChip => ({ text, tone });
  const lane = (id: string, title: string, top: number, bottom: number, tone: FlowLane['tone']): number => {
    lanes.push({ id, title, y: top, h: bottom - top, tone });
    return bottom;
  };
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

  // Lane 1, Audience: who the cadence is for, in the audience's words, with the people who match now.
  let top = 0;
  const startY = top + 26;
  const textW = CADENCE_WIDTH - (RAIL_X + EVENT_RADIUS + 6) - 12;
  const audienceChips = live
    ? [chip(`${live.audience.eligible} eligible`, 'accent'), chip(`${total(live.audience.excluded)} left out`, 'muted')]
    : [];
  const audienceLabel = [truncate(a.label, 40), ...wrap(paramWords(a, s.audience.params), textW, FONT.sub, 2).filter(Boolean)];
  nodes.push({
    kind: 'start', id: 'audience', x: RAIL_X, y: startY, label: audienceLabel, look: 'setting', selectable: true,
    ...(audienceChips.length > 0 ? { chips: audienceChips } : {}),
  });
  const audienceBottom = Math.max(startY + EVENT_RADIUS, eventChipsTop(startY, audienceLabel.length) + chipsHeight(audienceChips, EVENT_CHIPS_W));
  top = lane('lane-audience', 'Audience', top, audienceBottom + LANE_GAP, 'accent-2');

  // Lane 2, Code checks: what the server does before every send, the same for every workflow.
  const held = live ? live.steps.reduce((n, st) => n + st.deferred, 0) : 0;
  const checksY = top + LANE_GAP;
  const checksH = box('checks', SPINE_X, checksY, SPINE_W, 'shared', ['Before every send'], wrap(CHECKS_SUB, SPINE_W - 16, FONT.sub, 2), {
    selectable: true,
    ...(live ? { chips: [chip(`${held} held back`, held > 0 ? 'warning' : 'muted')] } : {}),
  });
  edges.push({ id: 'e:audience-checks', points: [[RAIL_X, startY + EVENT_RADIUS], [RAIL_X, checksY]] });
  top = lane('lane-checks', 'Code checks', top, checksY + checksH + LANE_GAP, 'accent');

  // Lane 3, Cadence: one box per step, in order, each with a day mark; the exits on the right.
  let y = top + LANE_GAP;
  let prev: { id: string; bottom: number; sent: number } | null = null;
  let lastMid = y;
  let lastBottom = y;
  s.steps.forEach((step, i) => {
    const row = liveOf(step.id);
    const kindWords = stepKindWords(step, names);
    const custom = step.label?.trim();
    const sampled = truncate(samplePreview(firstLine(stepText(step)), names.practice), MAX_TEXT);
    // The practice's own name for a step leads; what the step is, and says, follows under it.
    const sub = custom ? [truncate(kindWords, 52), ...wrap(sampled, SPINE_W - 16, FONT.sub, 1)] : wrap(sampled, SPINE_W - 16, FONT.sub, 2);
    const chips: FlowChip[] = row
      ? [
          chip(`${row.waiting} waiting`, 'muted'),
          chip(`${row.due_today} due today`, row.due_today > 0 ? 'accent' : 'muted'),
          chip(`${row.sent_30d} sent`, 'muted'),
          chip(`${row.replied_30d} replied`, 'success'),
        ]
      : [];
    const id = `step:${step.id}`;
    const h = box(id, SPINE_X, y, SPINE_W, 'setting', wrap(custom ?? kindWords, SPINE_W - 34, FONT.label, 1), sub, {
      chips,
      selectable: true,
      ...(row && row.due_today > 0 ? { pulse: true } : {}),
    });
    marks.push({ y: y + h / 2, text: offsetMark(step.timing) });
    if (prev) {
      edges.push({
        id: `e:${prev.id}-${step.id}`,
        points: [[RAIL_X, prev.bottom], [RAIL_X, y]],
        label: 'no reply',
        ...(live ? { traffic: trafficTier(prev.sent) } : {}),
      });
    } else {
      edges.push({ id: `e:checks-${step.id}`, points: [[RAIL_X, checksY + checksH], [RAIL_X, y]] });
    }
    prev = { id: step.id, bottom: y + h, sent: row?.sent_30d ?? 0 };
    lastMid = y + h / 2;
    lastBottom = y + h;
    y += h + STEP_GAP;
  });

  // The exits box: a header and one row per reason somebody left for in the last 30 days, never a zero.
  const exits = live ? RUN_EXIT_REASONS.filter((r): r is RunExitReason => (live.exits_30d[r] ?? 0) > 0) : [];
  const exitsSub = wrap(live ? (exits.length === 0 ? 'Nobody has left in 30 days' : '') : 'Appears with live counts', EXITS_W - 16, FONT.sub, 2).filter(Boolean);
  let ey = top + LANE_GAP;
  ey += box('exits', EXITS_X, ey, EXITS_W, 'shared', ['Exits · 30 days'], exitsSub, { minH: 30 }) + 6;
  for (const r of exits) {
    ey += box(`exit:${r}`, EXITS_X, ey, EXITS_W, 'shared', wrap(`${EXIT_WORDS[r]} ${live?.exits_30d[r] ?? 0}`, EXITS_W - 24, FONT.label, 2), [], { selectable: true, minH: 26 }) + 6;
  }
  const cadenceBottom = Math.max(lastBottom, ey - 6);
  top = lane('lane-cadence', 'Cadence', top, cadenceBottom + LANE_GAP, 'accent');

  // Lane 4, Assistant: a reply from any step goes to the assistant, and its end is the audience's goal.
  const assistantY = top + LANE_GAP;
  const assistantChips = live ? [chip(`${live.in_conversation} talking`, live.in_conversation > 0 ? 'accent' : 'muted')] : [];
  const assistantH = box('assistant', SPINE_X, assistantY, ASSISTANT_W, 'shared', wrap(`Patient replies → ${replyTitle(s, a, names)}`, ASSISTANT_W - 34, FONT.label, 2), [], {
    chips: assistantChips,
    selectable: true,
  });
  if (s.steps.length > 0) edges.push({ id: 'e:reply', points: [[RAIL_X, lastBottom], [RAIL_X, assistantY]], label: 'replies' });
  const goalY = assistantY + 24;
  const goalLabel = [a.goal ? GOAL_WORDS[a.goal] : 'Goal reached'];
  const goalChips = live ? [chip(`${live.goals_30d} in 30 days`, 'success')] : [];
  nodes.push({ kind: 'end', id: 'goal', x: GOAL_X, y: goalY, label: goalLabel, tone: 'won', look: 'shared', ...(goalChips.length > 0 ? { chips: goalChips } : {}) });
  edges.push({ id: 'e:goal', points: [[SPINE_X + ASSISTANT_W, goalY], [GOAL_X - EVENT_RADIUS, goalY]] });
  const goalBottom = goalY + EVENT_RADIUS + 12 + (goalLabel.length - 1) * 11 + 9 + chipsHeight(goalChips, END_CHIPS_W);
  top = lane('lane-assistant', 'Assistant', top, Math.max(assistantY + assistantH, goalBottom) + LANE_GAP, 'accent-2');

  // Lane 5, Staff: what runs out of steps becomes a task for a person; no on_exhausted, no lane.
  if (s.on_exhausted) {
    const staffY = top + LANE_GAP;
    const team = names.teams[s.on_exhausted.team_key] ?? s.on_exhausted.team_key;
    const open = live?.staff_open ?? 0;
    const staffChips = live ? [chip(`${open} open`, open > 0 ? 'warning' : 'muted')] : [];
    const staffH = box('staff', SPINE_X, staffY, SPINE_W, 'person', wrap(`${s.on_exhausted.title} · ${team}`, SPINE_W - 34, FONT.label, 2), ['when a patient runs out of steps'], { chips: staffChips });
    // The edge meets the box at the middle of its text, above the chips.
    const staffMid = staffY + (staffH - chipArea(staffChips, SPINE_W)) / 2;
    if (s.steps.length > 0) {
      const right = SPINE_X + SPINE_W;
      edges.push({ id: 'e:exhausted', points: [[right, lastMid], [GUTTER_X, lastMid], [GUTTER_X, staffMid], [right, staffMid]] });
    }
    top = lane('lane-staff', 'Staff', top, staffY + staffH + LANE_GAP, 'warning');
  }

  return { width: CADENCE_WIDTH, height: top, lanes, nodes, edges, requiredCount: 0, marks };
}

/** The run query a click on a node opens: a step's patients who wait there, an exit row's who left that way, the
 *  Assistant node's who replied; every other node has no list. */
export function nodeQuery(nodeId: string): { step?: string; state?: RunState; exit?: RunExitReason } | null {
  if (nodeId === 'assistant') return { exit: 'replied' };
  if (nodeId.startsWith('step:')) {
    const step = nodeId.slice('step:'.length);
    return /^s[0-9]{1,3}$/.test(step) ? { step, state: 'active' } : null;
  }
  if (nodeId.startsWith('exit:')) {
    const reason = RUN_EXIT_REASONS.find((r) => r === nodeId.slice('exit:'.length));
    return reason ? { exit: reason } : null;
  }
  return null;
}

/** The picture in words, for a screen reader (the SVG's label). */
export function diagramLabel(s: CadenceSettings, a: AudienceInfo): string {
  const first = s.steps[0];
  const last = s.steps[s.steps.length - 1];
  const steps = first && last ? `${s.steps.length} ${s.steps.length === 1 ? 'step' : 'steps'} ${first === last ? `at ${offsetMark(first.timing)}` : `from ${offsetMark(first.timing)} to ${offsetMark(last.timing)}`}` : 'no steps';
  const end = s.on_exhausted ? ', replies go to the assistant, and what runs out of steps becomes a task for a person.' : ', and replies go to the assistant.';
  return `How ${a.label} works: ${steps}${end}`;
}
