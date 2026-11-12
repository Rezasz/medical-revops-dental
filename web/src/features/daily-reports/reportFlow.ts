// A report workflow as a picture (spec §6.5 pattern 4, "Diagrams"): when it is prepared, what it gathers (a chip per source
// with ✓ or ✗ from its last run), the code that ranks and flags, how it is delivered (the Today card, and the push, faded
// when it is off) and who reads it. Pure: it builds the renderer's Flow (workflows/diagram/flow.ts) from the workflow, its
// live answer and, in the settings form, the unsaved values. Lanes stack top to bottom; every y follows the one before it.

import type { ReportLive, WorkflowDetail } from '@contracts';
import {
  boxHeight,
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
import { nextLine, pulsing } from './model';

export const REPORT_WIDTH = 560;

const LANE_GAP = 14;
const STEP_GAP = 26;
const SPINE_X = MARK_X + 8;
const SPINE_W = 292;
const RAIL_X = SPINE_X + SPINE_W / 2;
const TODAY_X = SPINE_X;
const TODAY_W = 120;
const PUSH_X = TODAY_X + TODAY_W + 12;
const PUSH_W = 190;
const GUARD_X = PUSH_X + PUSH_W + 12;
const GUARD_W = REPORT_WIDTH - GUARD_X - 8;

const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
const cap = (s: string): string => (s[0]?.toUpperCase() ?? '') + s.slice(1);

/** "07:00 · Mon–Fri": a run of three or more days in a row is a range; fewer are listed. */
export function scheduleLabel(at: string, days: readonly string[]): string {
  const idx = WEEKDAYS.flatMap((d, i) => (days.includes(d) ? [i] : []));
  const parts: string[] = [];
  for (let i = 0; i < idx.length; ) {
    let j = i;
    while (idx[j + 1] === (idx[j] as number) + 1) j += 1;
    const names = idx.slice(i, j + 1).map((n) => cap(WEEKDAYS[n] as string));
    if (names.length >= 3) parts.push(`${names[0]}–${names[names.length - 1]}`);
    else parts.push(...names);
    i = j + 1;
  }
  return `${at} · ${parts.length > 0 ? parts.join(', ') : 'no days'}`;
}

/** The values the picture draws from: the saved settings, or those with the form's unsaved changes on top. */
export interface ReportDraft {
  team_key?: string | null;
  at?: string;
  days?: readonly string[];
  push?: 'on' | 'off';
}

interface Values {
  team_key: string | null;
  at: string;
  days: readonly string[];
  push: 'on' | 'off';
}

function valuesOf(wf: WorkflowDetail, draft: ReportDraft | undefined): { v: Values; changed: boolean } {
  const s = wf.settings as Record<string, unknown>;
  const saved: Values = {
    team_key: typeof s['team_key'] === 'string' ? s['team_key'] : null,
    at: typeof s['at'] === 'string' ? s['at'] : '07:00',
    days: Array.isArray(s['days']) ? (s['days'] as string[]) : [],
    push: s['push'] === 'off' ? 'off' : 'on',
  };
  const v: Values = {
    team_key: draft && 'team_key' in draft ? (draft.team_key ?? null) : saved.team_key,
    at: draft?.at ?? saved.at,
    days: draft?.days ?? saved.days,
    push: draft?.push ?? saved.push,
  };
  const sameDays = v.days.length === saved.days.length && v.days.every((d) => saved.days.includes(d));
  return { v, changed: v.team_key !== saved.team_key || v.at !== saved.at || !sameDays || v.push !== saved.push };
}

const teamName = (wf: WorkflowDetail, key: string | null): string | null => (key === null ? null : (wf.teams.find((t) => t.key === key)?.name ?? key));

export function buildReportFlow(wf: WorkflowDetail, live: ReportLive | null, now: Date, draft?: ReportDraft): Flow {
  const { v, changed } = valuesOf(wf, draft);
  const team = teamName(wf, v.team_key);
  const nodes: FlowNode[] = [];
  const edges: FlowEdge[] = [];
  const lanes: FlowLane[] = [];
  const chip = (text: string, tone: FlowChip['tone']): FlowChip => ({ text, tone });
  const lane = (id: string, title: string, top: number, bottom: number, tone: FlowLane['tone']): number => {
    lanes.push({ id, title, y: top, h: bottom - top, tone });
    return bottom;
  };
  /** A rectangular node whose height comes from its text and chips, so nothing is drawn past its box. */
  const box = (id: string, x: number, y: number, w: number, look: NodeLook, label: string[], sub: string[], extra: { chips?: FlowChip[]; pulse?: boolean; dim?: boolean } = {}): number => {
    const h = boxHeight(label.length + sub.length, extra.chips, w);
    nodes.push({
      kind: 'task', id, x, y, w, h, label, sub, look,
      ...(extra.chips && extra.chips.length > 0 ? { chips: extra.chips } : {}),
      ...(extra.pulse ? { pulse: true } : {}),
      ...(extra.dim ? { dim: true } : {}),
    });
    return h;
  };

  // Lane 1, Schedule: when it is prepared, and when next. Next is the server's answer for the saved settings, so a change not yet saved says so instead.
  let top = 0;
  const y1 = LANE_GAP;
  const next = changed ? 'Unsaved change' : nextLine(live?.next_at ?? null, now);
  const h1 = box('schedule', SPINE_X, y1, SPINE_W, 'setting', [scheduleLabel(v.at, v.days)], next ? [next] : [], { ...(!changed && pulsing(live?.next_at ?? null, now) ? { pulse: true } : {}) });
  top = lane('lane-schedule', 'Schedule', top, y1 + h1 + LANE_GAP, 'accent-2');

  // Lane 2, Gather: a chip per source with its state from the last run; no run yet, no chips.
  const y2 = top + LANE_GAP;
  const sources = live?.last?.sources ?? [];
  const h2 = box('gather', SPINE_X, y2, SPINE_W, 'shared', ['Gather'], wrap('Dentrix, the mirror, insurance checks and open items', SPINE_W - 16, FONT.sub, 2), {
    chips: sources.map((s) => chip(`${s.ok ? '✓' : '✗'} ${s.label}`, s.ok ? 'success' : 'danger')),
  });
  edges.push({ id: 'e:schedule-gather', points: [[RAIL_X, y1 + h1], [RAIL_X, y2]] });
  top = lane('lane-gather', 'Gather', top, y2 + h2 + LANE_GAP, 'accent');

  // Lane 3, Rank and flag: code, the same everywhere.
  const y3 = top + LANE_GAP;
  const h3 = box('rank', SPINE_X, y3, SPINE_W, 'shared', ['Rank and flag'], ['Code ranks the call-first list'], {});
  edges.push({ id: 'e:gather-rank', points: [[RAIL_X, y2 + h2], [RAIL_X, y3]] });
  top = lane('lane-rank', 'Rank', top, y3 + h3 + LANE_GAP, 'accent');

  // Lane 4, Deliver: the Today card, and the push to the team (faded when it is off). The guard sits beside them.
  const mid = top + 10;
  const y4 = top + 34;
  const hToday = box('today', TODAY_X, y4, TODAY_W, 'setting', ['Today card'], ['for everyone'], {});
  const pushLabel = team !== null ? `Push to ${team}` : 'Push to admins';
  const hPush = box('push', PUSH_X, y4, PUSH_W, 'setting', wrap(pushLabel, PUSH_W - 34, FONT.label, 2), ['counts only'], { chips: v.push === 'off' ? [chip('Off', 'muted')] : [], ...(v.push === 'off' ? { dim: true } : {}) });
  const hGuard = box('guard', GUARD_X, y4, GUARD_W, 'shared', ['Read-only'], wrap('No patient is contacted.', GUARD_W - 16, FONT.sub, 3), {});
  const todayCx = TODAY_X + TODAY_W / 2;
  const pushCx = PUSH_X + PUSH_W / 2;
  edges.push({ id: 'e:rank-today', points: [[RAIL_X, y3 + h3], [RAIL_X, mid], [todayCx, mid], [todayCx, y4]] });
  edges.push({ id: 'e:rank-push', points: [[RAIL_X, mid], [pushCx, mid], [pushCx, y4]] });
  const rowBottom = y4 + Math.max(hToday, hPush, hGuard);
  top = lane('lane-deliver', 'Deliver', top, rowBottom + STEP_GAP, 'warning');

  // Lane 5, Read by: a person, the team.
  const y5 = top + LANE_GAP;
  const h5 = box('readers', SPINE_X, y5, SPINE_W, 'person', wrap(team ?? 'Admins', SPINE_W - 34, FONT.label, 2), ['read it on Today'], {});
  edges.push({ id: 'e:today-readers', points: [[todayCx, y4 + hToday], [todayCx, y5]] });
  edges.push({ id: 'e:push-readers', points: [[pushCx, y4 + hPush], [pushCx, y5]] });
  top = lane('lane-readers', 'Read by', top, y5 + h5 + LANE_GAP, 'success');

  return { width: REPORT_WIDTH, height: top, lanes, nodes, edges, requiredCount: 0 };
}

/** The picture in words, for a screen reader (the SVG's label). */
export function reportDiagramLabel(wf: WorkflowDetail, live: ReportLive | null): string {
  const { v } = valuesOf(wf, undefined);
  const when = live?.schedule ?? scheduleLabel(v.at, v.days);
  return `How ${wf.name} works: it is prepared at ${when}, read by ${teamName(wf, v.team_key) ?? 'admins'}, and nobody is contacted.`;
}
