import type { ActionInfo, Scenario } from '@contracts';
import { ArrowUp, Ban, Check, Pause, RotateCw, Search, Send, ShieldCheck, User, type LucideIcon } from 'lucide-react';
import { useMemo } from 'react';
import { FlowSvg, type FlowWords } from '../workflows/diagram/FlowDiagram';
import { buildScenarioFlow } from './flow';
import { channelsLine } from './model';

// Markers by node id (flow.ts): who or what does the step, the three early endings, and the loop on the step list.
const ICONS: Record<string, LucideIcon> = {
  'guard-in': ShieldCheck,
  match: Search,
  handoff: ArrowUp,
  completion: Check,
  'guard-out': ShieldCheck,
  send: Send,
  approve: User,
  'b-0': User,
  'b-1': Pause,
  'b-2': Ban,
  loop: RotateCw,
};
const HINT = 'Tap a step with a marker to read what it checks. The picture redraws as you edit.';
const WORDS: FlowWords = {
  rowOn: 'writes',
  rowOff: '',
  empty: 'No steps yet.',
  noTip: 'Nothing written yet.',
  openLabel: (label) => `${label}: show details`,
};

export interface DiagramContext {
  teams: { key: string; name: string }[];
  humanName: string;
  actions: ActionInfo[];
  cards: { title: string; team: string | null }[];
}

function summary(s: Scenario, team: string | null): string {
  const start = `What happens to a patient's message on ${channelsLine(s.channels)} for ${s.title.trim() || 'this scenario'}: guardrail cards read it first, then `;
  if (s.policy === 'human') return `${start}the assistant hands it to ${team ?? 'a team'} with a holding message.`;
  const end = s.policy === 'draft' ? 'staff approve the draft before anything is sent' : 'a checked reply is sent through the gate';
  return `${start}the assistant follows its steps, its reply is checked again, and ${end}.`;
}

/** The scenario as a diagram of what happens to a patient's message, redrawn from the scenario it is given (the form, while editing). */
export function ScenarioDiagram({ scenario, ctx }: { scenario: Scenario; ctx: DiagramContext }) {
  const teamName = ctx.teams.find((t) => t.key === scenario.team_key)?.name ?? null;
  const flow = useMemo(
    () => buildScenarioFlow(scenario, { teamName, humanName: ctx.humanName, actions: ctx.actions, cards: ctx.cards }),
    [scenario, teamName, ctx.humanName, ctx.actions, ctx.cards],
  );
  return <FlowSvg flow={flow} label={summary(scenario, teamName)} icons={ICONS} hint={HINT} words={WORDS} />;
}
