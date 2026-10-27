import type { PlaybookInput } from '@contracts';

/**
 * A BPMN-style picture of what happens to a lead of one type, drawn from its playbook. It is read-only: the order
 * of the questions is the AI's choice, so the diagram shows the steps the server enforces, not a script.
 */

export type FlowNode =
  | { kind: 'start' | 'end'; id: string; x: number; y: number; label: string[]; tone?: 'won' | 'lost' }
  | { kind: 'task' | 'send'; id: string; x: number; y: number; w: number; h: number; label: string[]; sub: string[]; tip?: string }
  | { kind: 'gateway'; id: string; x: number; y: number; label: string[]; labelSide: 'left' | 'right' }
  | { kind: 'boundary'; id: string; x: number; y: number; label: string[] }
  | { kind: 'subprocess'; id: string; x: number; y: number; w: number; h: number; title: string; rows: FlowRow[] };

export interface FlowRow {
  label: string;
  /** the untruncated label, for the tooltip */
  full: string;
  required: boolean;
}

export interface FlowEdge {
  id: string;
  points: [number, number][];
  label?: string;
}

export interface FlowLane {
  id: string;
  title: string;
  y: number;
  h: number;
  tone: 'navy' | 'gold' | 'teal' | 'green';
}

export interface Flow {
  width: number;
  height: number;
  lanes: FlowLane[];
  nodes: FlowNode[];
  edges: FlowEdge[];
  requiredCount: number;
}

export const FLOW_WIDTH = 380;
export const LANE_LABEL_W = 26;
const TASK_H = 46;
const MAIN_X = 150;
const MAIN_W = 176;
const SIDE_X = 314;
const SIDE_W = 116;
const ROW_H = 22;
const SUB_HEAD = 34;
const GATE_R = 22;
const EVENT_R = 13;
const BOUNDARY_GAP = 42;
/** Font sizes the renderer uses; wrapping estimates line width from them. */
export const FONT = { label: 11, sub: 9.5, row: 10.5 } as const;

/** Greedy word wrap by an average glyph width; long words are cut so nothing runs past its box. */
export function wrap(text: string, maxWidth: number, fontSize: number, maxLines = 3): string[] {
  const perLine = Math.max(4, Math.floor(maxWidth / (fontSize * 0.56)));
  const lines: string[] = [];
  let line = '';
  for (const word of text.trim().split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (next.length <= perLine) {
      line = next;
      continue;
    }
    if (line) lines.push(line);
    line = word.length > perLine ? `${word.slice(0, perLine - 1)}…` : word;
  }
  if (line) lines.push(line);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  const last = kept[maxLines - 1] ?? '';
  kept[maxLines - 1] = `${last.slice(0, Math.max(0, perLine - 1))}…`;
  return kept;
}

export function truncate(text: string, max: number): string {
  const t = text.trim();
  return t.length <= max ? t : `${t.slice(0, max - 1)}…`;
}

export function buildFlow(playbook: Pick<PlaybookInput, 'label' | 'fields' | 'opening_message' | 'handover_message_to_lead' | 'agent_message_template'>): Flow {
  const nodes: FlowNode[] = [];
  const edges: FlowEdge[] = [];
  const lanes: FlowLane[] = [];
  const task = (id: string, kind: 'task' | 'send', cx: number, y: number, w: number, label: string, sub = '', tip?: string): FlowNode => {
    const node: FlowNode = {
      kind, id, x: cx - w / 2, y, w, h: TASK_H,
      // Every task carries a marker icon in its top-left corner.
      label: wrap(label, w - 34, FONT.label, 1),
      sub: sub ? wrap(sub, w - 16, FONT.sub, 2) : [],
      ...(tip ? { tip } : {}),
    };
    nodes.push(node);
    return node;
  };

  // Lane 1: how a lead arrives. Portal leads already carry their type; WhatsApp leads get one from the AI.
  let top = 0;
  const portalX = 100;
  const waX = 250;
  const startY = top + 24;
  nodes.push({ kind: 'start', id: 'start-portal', x: portalX, y: startY, label: ['Bayut / Property Finder'] });
  nodes.push({ kind: 'start', id: 'start-wa', x: waX, y: startY, label: ['WhatsApp message'] });
  const tasksY = startY + EVENT_R + 30;
  task('opening', 'send', portalX, tasksY, 136, 'Send opening', 'from the playbook', playbook.opening_message);
  task('classify', 'task', waX, tasksY, 136, 'AI picks a type', `this one: ${playbook.label || 'unnamed'}`);
  nodes.push({ kind: 'end', id: 'end-personal', x: 356, y: tasksY + TASK_H / 2, label: ['Not a', 'lead'] });
  edges.push({ id: 'e-portal', points: [[portalX, startY + EVENT_R], [portalX, tasksY]] });
  edges.push({ id: 'e-wa', points: [[waX, startY + EVENT_R], [waX, tasksY]] });
  edges.push({ id: 'e-personal', points: [[waX + 68, tasksY + TASK_H / 2], [356 - EVENT_R, tasksY + TASK_H / 2]] });
  const lane1H = tasksY + TASK_H + 20 - top;
  lanes.push({ id: 'lane-lead', title: 'Lead', y: top, h: lane1H, tone: 'navy' });

  // Lane 2: the AI asks the playbook's fields until every required one is answered.
  top += lane1H;
  const subTop = top + 22;
  const subW = 222;
  const subX = MAIN_X - subW / 2;
  const rows: FlowRow[] = playbook.fields.map((f) => ({ label: truncate(f.label || f.key || 'Unnamed field', 20), full: f.label || f.key, required: f.required }));
  const boundaryLabels = [
    ['Admin types', 'AI pauses'],
    ['Complaint or', 'haggling → admin'],
    ['20th AI reply', 'admin takes over'],
  ];
  const subH = Math.max(SUB_HEAD + Math.max(rows.length, 1) * ROW_H + 22, 20 + boundaryLabels.length * BOUNDARY_GAP);
  nodes.push({ kind: 'subprocess', id: 'ask', x: subX, y: subTop, w: subW, h: subH, title: 'Ask before handover', rows });
  boundaryLabels.forEach((label, i) => {
    nodes.push({ kind: 'boundary', id: `b-${i}`, x: subX + subW, y: subTop + 30 + i * BOUNDARY_GAP, label });
  });
  const mergeY = subTop - 12;
  edges.push({ id: 'e-opening', points: [[portalX, tasksY + TASK_H], [portalX, mergeY], [MAIN_X, mergeY], [MAIN_X, subTop]] });
  edges.push({ id: 'e-classify', points: [[waX, tasksY + TASK_H], [waX, mergeY], [MAIN_X, mergeY], [MAIN_X, subTop]] });

  const requiredCount = rows.filter((r) => r.required).length;
  const g1Y = subTop + subH + 24 + GATE_R;
  nodes.push({
    kind: 'gateway', id: 'g-required', x: MAIN_X, y: g1Y, labelSide: 'right',
    label: requiredCount === 0 ? ['Lead ready?', 'no required fields'] : wrap(`All ${requiredCount} required answered?`, 150, FONT.label),
  });
  edges.push({ id: 'e-ask', points: [[MAIN_X, subTop + subH], [MAIN_X, g1Y - GATE_R]] });
  const loopX = LANE_LABEL_W + 10;
  edges.push({ id: 'e-no', label: 'no', points: [[MAIN_X - GATE_R, g1Y], [loopX, g1Y], [loopX, subTop + 17], [subX, subTop + 17]] });
  const qualY = g1Y + GATE_R + 22;
  task('qualify', 'task', MAIN_X, qualY, MAIN_W, 'Mark qualified', 'AI calls mark_qualified');
  edges.push({ id: 'e-yes', label: 'yes', points: [[MAIN_X, g1Y + GATE_R], [MAIN_X, qualY]] });
  const lane2H = qualY + TASK_H + 18 - top;
  lanes.push({ id: 'lane-ai', title: `AI · ${truncate(playbook.label || 'Unnamed', 22)}`, y: top, h: lane2H, tone: 'gold' });

  // Lane 3: the server finds an agent, or asks the admin for one.
  top += lane2H;
  const g2Y = top + 20 + GATE_R;
  nodes.push({ kind: 'gateway', id: 'g-agent', x: MAIN_X, y: g2Y, labelSide: 'left', label: ['Agent found?', "portal's agent,", 'else round robin'] });
  edges.push({ id: 'e-qualified', points: [[MAIN_X, qualY + TASK_H], [MAIN_X, g2Y - GATE_R]] });
  const needY = g2Y + GATE_R + 8;
  task('needs-agent', 'send', SIDE_X, needY, SIDE_W, 'Needs agent', 'admin alerted on WhatsApp');
  edges.push({ id: 'e-agent-no', label: 'no', points: [[MAIN_X + GATE_R, g2Y], [SIDE_X, g2Y], [SIDE_X, needY]] });
  const assignY = needY + TASK_H + 22;
  task('assign', 'task', SIDE_X, assignY, SIDE_W, 'Admin assigns');
  edges.push({ id: 'e-need', points: [[SIDE_X, needY + TASK_H], [SIDE_X, assignY]] });
  task('handover', 'send', MAIN_X, assignY, MAIN_W, 'Hand over', 'agent and lead messaged; AI stops', `To the lead:\n${playbook.handover_message_to_lead}\n\nTo the agent:\n${playbook.agent_message_template}`);
  edges.push({ id: 'e-agent-yes', label: 'yes', points: [[MAIN_X, g2Y + GATE_R], [MAIN_X, assignY]] });
  edges.push({ id: 'e-assign', points: [[SIDE_X - SIDE_W / 2, assignY + TASK_H / 2], [MAIN_X + MAIN_W / 2, assignY + TASK_H / 2]] });
  const bitrixY = assignY + TASK_H + 22;
  task('bitrix', 'task', MAIN_X, bitrixY, MAIN_W, 'Update Bitrix24', 'lead marked qualified');
  edges.push({ id: 'e-handover', points: [[MAIN_X, assignY + TASK_H], [MAIN_X, bitrixY]] });
  const lane3H = bitrixY + TASK_H + 18 - top;
  lanes.push({ id: 'lane-team', title: 'Lead Desk', y: top, h: lane3H, tone: 'teal' });

  // Lane 4: the agent's part.
  top += lane3H;
  const contactedY = top + 20;
  task('contacted', 'task', MAIN_X, contactedY, MAIN_W, 'Contacted', "agent's first message, or set by the agent");
  edges.push({ id: 'e-bitrix', points: [[MAIN_X, bitrixY + TASK_H], [MAIN_X, contactedY]] });
  const viewingY = contactedY + TASK_H + 22;
  task('viewing', 'task', MAIN_X, viewingY, MAIN_W, 'Viewing', 'set by the agent');
  edges.push({ id: 'e-contacted', points: [[MAIN_X, contactedY + TASK_H], [MAIN_X, viewingY]] });
  const g3Y = viewingY + TASK_H + 20 + GATE_R;
  nodes.push({ kind: 'gateway', id: 'g-outcome', x: MAIN_X, y: g3Y, labelSide: 'right', label: [] });
  edges.push({ id: 'e-viewing', points: [[MAIN_X, viewingY + TASK_H], [MAIN_X, g3Y - GATE_R]] });
  const endY = g3Y + GATE_R + 22;
  const wonX = MAIN_X - 70;
  const lostX = MAIN_X + 70;
  nodes.push({ kind: 'end', id: 'end-won', x: wonX, y: endY, label: ['Won'], tone: 'won' });
  nodes.push({ kind: 'end', id: 'end-lost', x: lostX, y: endY, label: ['Lost'], tone: 'lost' });
  edges.push({ id: 'e-won', points: [[MAIN_X - GATE_R, g3Y], [wonX, g3Y], [wonX, endY - EVENT_R]] });
  edges.push({ id: 'e-lost', points: [[MAIN_X + GATE_R, g3Y], [lostX, g3Y], [lostX, endY - EVENT_R]] });
  const lane4H = endY + EVENT_R + 34 - top;
  lanes.push({ id: 'lane-agent', title: 'Agent', y: top, h: lane4H, tone: 'green' });

  return { width: FLOW_WIDTH, height: top + lane4H, lanes, nodes, edges, requiredCount };
}

export const EVENT_RADIUS = EVENT_R;
export const GATEWAY_RADIUS = GATE_R;
export const SUBPROCESS_HEAD = SUB_HEAD;
export const ROW_HEIGHT = ROW_H;
