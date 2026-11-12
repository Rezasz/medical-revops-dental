// The diagrams that existed before the workflow diagrams grew: the retired lead-type flow and FD-37's three scenario flows,
// each rendered to static markup. flowsvg.test.tsx compares them with the markup the renderer drew before it grew.

import type { ActionInfo, Scenario } from '@contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { ScenarioDiagram } from '../../scenarios/ScenarioDiagram';
import { FlowDiagram } from './FlowDiagram';

const action = (name: string, kind: 'read' | 'write', group: 'builtin' | 'practice' = 'practice'): ActionInfo => ({
  name,
  kind,
  description: `Does ${name}.`,
  group,
  tiers: ['verified'],
  channels: ['phone', 'other'],
});

const ctx = {
  teams: [{ key: 'front_office', name: 'Front Office' }],
  humanName: 'Dana',
  actions: [action('find_slots', 'read'), action('book_slot', 'write'), action('add_note', 'write', 'builtin'), action('hand_off', 'write', 'builtin')],
  cards: [
    { title: 'Emergency', team: 'Clinical' },
    { title: 'Money', team: 'Billing' },
    { title: 'Off topic', team: null },
  ],
};

const base: Scenario = {
  key: 'running_late',
  title: 'Running late',
  when_applies: 'The patient says they will be late for a visit.',
  steps: '1. Offer times with @find_slots.\n2. Book it with @book_slot.\n3. Say thanks.',
  policy: 'auto',
  team_key: 'front_office',
  priority: 'normal',
  holding: null,
  completes_with: 'book_slot',
  channels: ['sms', 'webchat'],
  openers: [],
  enabled: true,
};

const lead = {
  label: 'Off-plan',
  fields: [
    { key: 'budget', label: 'Budget', required: true },
    { key: 'area', label: 'Area', required: true },
    { key: 'name', label: 'Name', required: false },
  ],
  opening_message: 'Hi {lead_name}!',
  handover_message_to_lead: '{agent_first_name} will call you.',
  agent_message_template: 'New lead {lead_name}',
};

/** Name → the static markup of one existing diagram. */
export function existingDiagrams(): Record<string, string> {
  const scenario = (s: Scenario) => renderToStaticMarkup(<ScenarioDiagram scenario={s} ctx={ctx} />);
  return {
    lead: renderToStaticMarkup(<FlowDiagram input={lead} />),
    'scenario-auto': scenario(base),
    'scenario-draft': scenario({ ...base, policy: 'draft', title: 'Reschedule' }),
    'scenario-human': scenario({ ...base, policy: 'human', holding: 'person_handoff', completes_with: null, steps: '' }),
  };
}
