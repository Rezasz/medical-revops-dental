/**
 * A BPMN-style picture of what happens to a lead of one type, drawn from that type's setup. It is read-only: the order
 * of the questions is the AI's choice, so the diagram shows the steps the server enforces, not a script.
 * Kept from the retired lead-type editor (FD-92) to be generalised for workflow diagrams.
 */

/** What the renderer draws: the shape the retired lead-type editor passed in, unchanged. */
export interface FlowInput {
  label: string;
  fields: { key: string; label: string; required: boolean }[];
  opening_message: string;
  handover_message_to_lead: string;
  agent_message_template: string;
}

/** Which box a workflow node is drawn as: light (this workflow's settings), dark (code that is the same everywhere) or amber (a person). */
export type NodeLook = 'setting' | 'shared' | 'person';

/** A live count beside a box, in a tone the renderer maps to a token. */
export interface FlowChip {
  text: string;
  tone: 'muted' | 'accent' | 'warning' | 'success' | 'danger';
}

/** What the workflow diagrams add to a node; every field is optional, and a diagram that sets none draws as it always did. */
export interface NodeExtras {
  look?: NodeLook;
  chips?: FlowChip[];
  /** a soft ring around the box: something is due */
  pulse?: boolean;
  /** the node can be selected, to see who is there */
  selectable?: boolean;
  /** drawn faded: the step is set up but switched off */
  dim?: boolean;
}

export type FlowNode =
  | ({ kind: 'start' | 'end'; id: string; x: number; y: number; label: string[]; tone?: 'won' | 'lost' } & NodeExtras)
  | ({ kind: 'task' | 'send'; id: string; x: number; y: number; w: number; h: number; label: string[]; sub: string[]; tip?: string } & NodeExtras)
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
  /** the marching-dash speed, busiest 3; 0 or absent draws the edge still */
  traffic?: 0 | 1 | 2 | 3;
}

export interface FlowLane {
  id: string;
  title: string;
  y: number;
  h: number;
  tone: 'accent' | 'warning' | 'accent-2' | 'success';
}

export interface Flow {
  width: number;
  height: number;
  lanes: FlowLane[];
  nodes: FlowNode[];
  edges: FlowEdge[];
  requiredCount: number;
  /** the day ruler, in the gutter beside the lane labels: one mark at a y */
  marks?: { y: number; text: string }[];
}

export const FLOW_WIDTH = 380;
export const LANE_LABEL_W = 26;
/** The day ruler's marks are right-aligned at this x, just inside the lane label gutter. */
export const MARK_X = LANE_LABEL_W + 46;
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

// Chips are laid out left to right and wrap; the builder sizes a box from the same numbers the renderer draws with.
export const CHIP_H = 15;
export const CHIP_GAP = 4;
export const CHIP_FONT = 8.5;

export function chipWidth(text: string): number {
  return Math.ceil(text.length * CHIP_FONT * 0.56) + 12;
}

/** Each chip's x (from the row's left edge), row and width, wrapping when the next one would pass `maxWidth`. */
export function chipLayout(chips: FlowChip[], maxWidth: number): { chip: FlowChip; x: number; row: number; w: number }[] {
  let x = 0;
  let row = 0;
  return chips.map((chip) => {
    const w = chipWidth(chip.text);
    if (x > 0 && x + w > maxWidth) {
      x = 0;
      row += 1;
    }
    const placed = { chip, x, row, w };
    x += w + CHIP_GAP;
    return placed;
  });
}

/** The height the chips need in `maxWidth`: 0 for none. */
export function chipsHeight(chips: FlowChip[] | undefined, maxWidth: number): number {
  if (!chips || chips.length === 0) return 0;
  const rows = Math.max(...chipLayout(chips, maxWidth).map((c) => c.row)) + 1;
  return rows * CHIP_H + (rows - 1) * CHIP_GAP;
}

/** The strip a box gives its chips: the chips' rows and the padding under them; 0 when it has none. */
export function chipArea(chips: FlowChip[] | undefined, boxWidth: number): number {
  return chips && chips.length > 0 ? chipsHeight(chips, boxWidth - 16) + 8 : 0;
}

/** A box's height for `lines` lines of text and its chips: at least `min`, the height every plain box has. */
export function boxHeight(lines: number, chips: FlowChip[] | undefined, boxWidth: number, min = 46): number {
  return Math.max(min, lines * 12 + 14) + chipArea(chips, boxWidth);
}

/** Where a start event's chips begin: under its last line of text, which sits at the circle's centre and runs down. */
export const eventChipsTop = (y: number, lines: number): number => y + (Math.max(lines, 1) - 1) * 11 + 11;

export function truncate(text: string, max: number): string {
  const t = text.trim();
  return t.length <= max ? t : `${t.slice(0, max - 1)}…`;
}

export function buildFlow(input: FlowInput): Flow {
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
  task('opening', 'send', portalX, tasksY, 136, 'Send opening', 'from the template', input.opening_message);
  task('classify', 'task', waX, tasksY, 136, 'AI picks a type', `this one: ${input.label || 'unnamed'}`);
  nodes.push({ kind: 'end', id: 'end-personal', x: 356, y: tasksY + TASK_H / 2, label: ['Not a', 'lead'] });
  edges.push({ id: 'e-portal', points: [[portalX, startY + EVENT_R], [portalX, tasksY]] });
  edges.push({ id: 'e-wa', points: [[waX, startY + EVENT_R], [waX, tasksY]] });
  edges.push({ id: 'e-personal', points: [[waX + 68, tasksY + TASK_H / 2], [356 - EVENT_R, tasksY + TASK_H / 2]] });
  const lane1H = tasksY + TASK_H + 20 - top;
  lanes.push({ id: 'lane-lead', title: 'Lead', y: top, h: lane1H, tone: 'accent' });

  // Lane 2: the AI asks the type's fields until every required one is answered.
  top += lane1H;
  const subTop = top + 22;
  const subW = 222;
  const subX = MAIN_X - subW / 2;
  const rows: FlowRow[] = input.fields.map((f) => ({ label: truncate(f.label || f.key || 'Unnamed field', 20), full: f.label || f.key, required: f.required }));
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
  lanes.push({ id: 'lane-ai', title: `AI · ${truncate(input.label || 'Unnamed', 22)}`, y: top, h: lane2H, tone: 'warning' });

  // Lane 3: the server finds an agent, or asks the admin for one.
  top += lane2H;
  const g2Y = top + 20 + GATE_R;
  nodes.push({ kind: 'gateway', id: 'g-agent', x: MAIN_X, y: g2Y, labelSide: 'left', label: ['Agent found?', 'by round robin'] });
  edges.push({ id: 'e-qualified', points: [[MAIN_X, qualY + TASK_H], [MAIN_X, g2Y - GATE_R]] });
  const needY = g2Y + GATE_R + 8;
  task('needs-agent', 'send', SIDE_X, needY, SIDE_W, 'Needs agent', 'admin alerted on WhatsApp');
  edges.push({ id: 'e-agent-no', label: 'no', points: [[MAIN_X + GATE_R, g2Y], [SIDE_X, g2Y], [SIDE_X, needY]] });
  const assignY = needY + TASK_H + 22;
  task('assign', 'task', SIDE_X, assignY, SIDE_W, 'Admin assigns');
  edges.push({ id: 'e-need', points: [[SIDE_X, needY + TASK_H], [SIDE_X, assignY]] });
  task('handover', 'send', MAIN_X, assignY, MAIN_W, 'Hand over', 'agent and lead messaged; AI stops', `To the lead:\n${input.handover_message_to_lead}\n\nTo the agent:\n${input.agent_message_template}`);
  edges.push({ id: 'e-agent-yes', label: 'yes', points: [[MAIN_X, g2Y + GATE_R], [MAIN_X, assignY]] });
  edges.push({ id: 'e-assign', points: [[SIDE_X - SIDE_W / 2, assignY + TASK_H / 2], [MAIN_X + MAIN_W / 2, assignY + TASK_H / 2]] });
  const lane3H = assignY + TASK_H + 18 - top;
  lanes.push({ id: 'lane-team', title: 'Medical RevOps', y: top, h: lane3H, tone: 'accent-2' });

  // Lane 4: the agent's part.
  top += lane3H;
  const contactedY = top + 20;
  task('contacted', 'task', MAIN_X, contactedY, MAIN_W, 'Contacted', 'set by the agent');
  edges.push({ id: 'e-handover', points: [[MAIN_X, assignY + TASK_H], [MAIN_X, contactedY]] });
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
  lanes.push({ id: 'lane-agent', title: 'Agent', y: top, h: lane4H, tone: 'success' });

  return { width: FLOW_WIDTH, height: top + lane4H, lanes, nodes, edges, requiredCount };
}

export const EVENT_RADIUS = EVENT_R;
export const GATEWAY_RADIUS = GATE_R;
export const SUBPROCESS_HEAD = SUB_HEAD;
export const ROW_HEIGHT = ROW_H;

/** The widths the chips of a start and of an end event wrap in, for the builder and the renderer alike. */
export const EVENT_CHIPS_W = 300;
export const END_CHIPS_W = 120;

/** A start event's clickable extent: its circle, its lines of text and its chips, with a little around them. */
export function eventBox(n: { x: number; y: number; label: string[]; chips?: FlowChip[] }): { x: number; y: number; w: number; h: number } {
  const left = n.x - EVENT_R - 4;
  const top = n.y - EVENT_R - 4;
  const textLeft = n.x + EVENT_R + 6;
  const chips = n.chips && n.chips.length > 0 ? chipLayout(n.chips, EVENT_CHIPS_W) : [];
  const right = Math.max(textLeft + Math.max(0, ...n.label.map((l) => l.length)) * FONT.sub * 0.56, textLeft + Math.max(0, ...chips.map((c) => c.x + c.w))) + 4;
  const textBottom = n.y + (Math.max(n.label.length, 1) - 1) * 11 + 8;
  const bottom = Math.max(n.y + EVENT_R, textBottom, chips.length > 0 ? eventChipsTop(n.y, n.label.length) + chipsHeight(n.chips, EVENT_CHIPS_W) : 0) + 4;
  return { x: left, y: top, w: right - left, h: bottom - top };
}

/** What a selectable node says to a screen reader: its words, then its counts. */
export function nodeAriaLabel(n: { label: string[]; chips?: FlowChip[] }): string {
  const words = n.label.join(' ');
  return n.chips && n.chips.length > 0 ? `${words}. ${n.chips.map((c) => c.text).join(', ')}` : words;
}
