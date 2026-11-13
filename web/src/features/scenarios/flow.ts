// The scenario's diagram: what happens to a patient's message, drawn from the form as it stands (spec §6.6 "Scenarios").
// Pure: it builds the renderer's Flow (features/workflows/diagram) from a scenario and a little context, in the
// scenario's own words. Lanes stack top to bottom; every y below follows the one before it.

import type { ActionInfo, Scenario } from '@contracts';
import { EVENT_RADIUS, FLOW_WIDTH, FONT, GATEWAY_RADIUS, LANE_LABEL_W, ROW_HEIGHT, SUBPROCESS_HEAD, truncate, wrap, type Flow, type FlowEdge, type FlowLane, type FlowNode, type FlowRow } from '../workflows/diagram/flow';
import { channelsLine, HOLDING_LABELS, stepLines } from './model';

const TASK_H = 46;
const MAIN_X = 150;
const MAIN_W = 176;
const END_X = 324;
const GATE_R = GATEWAY_RADIUS;
const EVENT_R = EVENT_RADIUS;
const BOUNDARY_GAP = 42;
const MAX_ROWS = 8;
const ROW_LABEL = 21;
const POLICY_WORD = { auto: 'Auto', draft: 'Draft', human: 'Human' } as const;

export interface ScenarioFlowContext {
  /** the scenario's team's name; null while none is chosen */
  teamName: string | null;
  /** the practice's human contact, for the boundary and the check's tip */
  humanName: string;
  actions: ActionInfo[];
  /** the guardrail cards that are on: each title and the team name it hands off to */
  cards: { title: string; team: string | null }[];
}

export function buildScenarioFlow(s: Scenario, ctx: ScenarioFlowContext): Flow {
  const nodes: FlowNode[] = [];
  const edges: FlowEdge[] = [];
  const lanes: FlowLane[] = [];
  const team = ctx.teamName ?? 'a team';
  const human = truncate(ctx.humanName || 'a person', 10);
  const task = (id: string, kind: 'task' | 'send', y: number, label: string, sub = '', tip?: string): number => {
    nodes.push({
      kind, id, x: MAIN_X - MAIN_W / 2, y, w: MAIN_W, h: TASK_H,
      label: wrap(label, MAIN_W - 34, FONT.label, 1),
      sub: sub ? wrap(sub, MAIN_W - 16, FONT.sub, 2) : [],
      ...(tip !== undefined ? { tip } : {}),
    });
    return y + TASK_H;
  };
  const down = (id: string, fromY: number, toY: number, label?: string, x = MAIN_X): void => {
    edges.push({ id, points: [[x, fromY], [x, toY]], ...(label ? { label } : {}) });
  };
  const endEvent = (id: string, x: number, y: number, label: string[], tone?: 'won' | 'lost'): void => {
    nodes.push({ kind: 'end', id, x, y, label, ...(tone ? { tone } : {}) });
  };
  const lane = (id: string, title: string, top: number, bottom: number, tone: FlowLane['tone']): number => {
    lanes.push({ id, title, y: top, h: bottom - top, tone });
    return bottom;
  };

  // Lane 1, Patient: the message arrives on the scenario's channels.
  let top = 0;
  const startY = 26;
  const startLabel = `Message on ${channelsLine(s.channels)}`;
  nodes.push({ kind: 'start', id: 'start', x: MAIN_X, y: startY, label: wrap(startLabel, FLOW_WIDTH - (MAIN_X + EVENT_R + 6) - 8, FONT.sub, 2) });
  top = lane('lane-patient', 'Patient', top, startY + EVENT_R + 14, 'accent');

  // Lane 2, Code checks: the guardrail cards read the message before the assistant does.
  const guardY = top + 16;
  const cardLines = ctx.cards.map((c) => `${c.title} · ${c.team ?? 'no hand-off'}`);
  const cardTip = cardLines.length > 0 ? `Checked before the assistant reads the message:\n${cardLines.join('\n')}` : 'No guardrail card is on.';
  const guardBottom = task('guard-in', 'send', guardY, 'Guardrails in', `${ctx.cards.length} ${ctx.cards.length === 1 ? 'card' : 'cards'}`, cardTip);
  down('e-start', startY + EVENT_R, guardY);
  const cardGateY = guardBottom + 18 + GATE_R;
  nodes.push({ kind: 'gateway', id: 'g-card', x: MAIN_X, y: cardGateY, labelSide: 'left', label: ['A card fires?'] });
  down('e-guard', guardBottom, cardGateY - GATE_R);
  endEvent('end-fixed', END_X, cardGateY, ['Fixed message', 'and hand-off']);
  edges.push({ id: 'e-fired', label: 'yes', points: [[MAIN_X + GATE_R, cardGateY], [END_X - EVENT_R, cardGateY]] });
  top = lane('lane-code', 'Code checks', top, cardGateY + GATE_R + 22, 'warning');

  // Lane 3, Assistant: matching, the policy, then the steps or the hand-off.
  const matchY = top + 20;
  const matchBottom = task('match', 'send', matchY, `Matches ${truncate(s.title || 'this scenario', 14)}`, 'when it applies', s.when_applies);
  down('e-nocard', cardGateY + GATE_R, matchY, 'no');
  const policyY = matchBottom + 18 + GATE_R;
  nodes.push({ kind: 'gateway', id: 'g-policy', x: MAIN_X, y: policyY, labelSide: 'right', label: [`Policy: ${POLICY_WORD[s.policy]}`] });
  down('e-match', matchBottom, policyY - GATE_R);

  let requiredCount = 0;
  let tail: number; // where the assistant lane's last node ends: the edge out of it starts there
  if (s.policy === 'human') {
    const handoffY = policyY + GATE_R + 22;
    const holding = HOLDING_LABELS[s.holding ?? 'person_handoff'];
    const bottom = task('handoff', 'send', handoffY, 'Hand off', `to ${team} with a holding message`, `Sends the fixed message "${holding}", then hands the conversation to ${team}.`);
    down('e-human', policyY + GATE_R, handoffY, 'human');
    const endY = bottom + 22 + EVENT_R;
    endEvent('end-handoff', MAIN_X, endY, ['Handed off']);
    down('e-handoff', bottom, endY - EVENT_R);
    lane('lane-assistant', 'Assistant', top, endY + EVENT_R + 34, 'accent-2');
    return { width: FLOW_WIDTH, height: endY + EVENT_R + 34, lanes, nodes, edges, requiredCount };
  }

  // Auto and draft: a step list with one row per step, a write action marked, and the three ways it ends early.
  const lines = stepLines(s.steps, ctx.actions.map((a) => a.name));
  const isWrite = (action: string): boolean => ctx.actions.find((a) => a.name === action)?.kind === 'write';
  const rows: FlowRow[] = lines.map((l) => {
    const full = l.parts.map((p) => ('text' in p ? p.text : `@${p.action}`)).join('');
    return { label: truncate(full, ROW_LABEL), full, required: l.parts.some((p) => 'action' in p && isWrite(p.action)) };
  });
  requiredCount = rows.filter((r) => r.required).length;
  const shown = rows.length > MAX_ROWS ? [...rows.slice(0, MAX_ROWS - 1), { label: `+ ${rows.length - (MAX_ROWS - 1)} more steps`, full: `${rows.length - (MAX_ROWS - 1)} more steps`, required: false }] : rows;
  const subW = 222;
  const subX = MAIN_X - subW / 2;
  const subY = policyY + GATE_R + 24;
  const boundaryLabels = [[`Asks for ${human}`, '→ hand off'], ['Staff replies', '→ reply dropped'], ['5 rounds', '→ final reply']];
  const subH = Math.max(SUBPROCESS_HEAD + Math.max(shown.length, 1) * ROW_HEIGHT + 22, 20 + boundaryLabels.length * BOUNDARY_GAP);
  nodes.push({ kind: 'subprocess', id: 'steps', x: subX, y: subY, w: subW, h: subH, title: 'How to handle', rows: shown });
  boundaryLabels.forEach((labelLines, i) => {
    nodes.push({ kind: 'boundary', id: `b-${i}`, x: subX + subW, y: subY + 30 + i * BOUNDARY_GAP, label: labelLines });
  });
  down('e-policy', policyY + GATE_R, subY, POLICY_WORD[s.policy].toLowerCase());
  tail = subY + subH;
  if (s.completes_with !== null) {
    const doneY = tail + 22;
    const bottom = task('completion', 'task', doneY, 'Completion check', `code runs ${s.completes_with} once its details are in`);
    down('e-steps', tail, doneY);
    tail = bottom;
  }
  top = lane('lane-assistant', 'Assistant', top, tail + 18, 'accent-2');

  // Lane 4, Checks out: the reply is read again before anything leaves.
  const outY = top + 20;
  const outTip = `Held if the reply states an amount, gives a diagnosis, says "you need" a treatment, promises coverage or a result, or says "I'm ${ctx.humanName || 'a person'}".`;
  const outBottom = task('guard-out', 'send', outY, 'Guardrails out', 'amounts, diagnoses, promises', outTip);
  down('e-out', tail, outY);
  const safeY = outBottom + 20 + GATE_R;
  nodes.push({ kind: 'gateway', id: 'g-safe', x: MAIN_X, y: safeY, labelSide: 'left', label: ['Reply safe?'] });
  down('e-safe', outBottom, safeY - GATE_R);
  endEvent('end-held', END_X, safeY, ['Held ·', 'hand off to', truncate(team, 16)], 'lost');
  edges.push({ id: 'e-unsafe', label: 'no', points: [[MAIN_X + GATE_R, safeY], [END_X - EVENT_R, safeY]] });

  if (s.policy === 'auto') {
    const sendY = safeY + GATE_R + 22;
    const sendBottom = task('send', 'task', sendY, 'Send through the gate', 'quiet hours and opt-outs apply');
    down('e-yes', safeY + GATE_R, sendY, 'yes');
    const endY = sendBottom + 22 + EVENT_R;
    endEvent('end-sent', MAIN_X, endY, ['Reply sent'], 'won');
    down('e-send', sendBottom, endY - EVENT_R);
    const bottom = endY + EVENT_R + 34;
    lane('lane-out', 'Checks out', top, bottom, 'warning');
    return { width: FLOW_WIDTH, height: bottom, lanes, nodes, edges, requiredCount };
  }

  top = lane('lane-out', 'Checks out', top, safeY + GATE_R + 26, 'warning');
  // Lane 5, Staff: a draft waits for a person.
  const approveY = top + 20;
  const approveBottom = task('approve', 'task', approveY, 'Staff approve draft', 'writes run on approval');
  down('e-draft', safeY + GATE_R, approveY, 'yes');
  const endY = approveBottom + 22 + EVENT_R;
  endEvent('end-staff', MAIN_X, endY, ['Sent by staff'], 'won');
  down('e-approve', approveBottom, endY - EVENT_R);
  const bottom = endY + EVENT_R + 34;
  lane('lane-staff', 'Staff', top, bottom, 'success');
  return { width: FLOW_WIDTH, height: bottom, lanes, nodes, edges, requiredCount };
}
