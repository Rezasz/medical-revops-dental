// The Scenarios page's pure logic: the @action picker, the steps as numbered lines with chips, the form's checks (which
// mirror the server's, so a refusal is rarely a surprise) and the list's words. Nothing here touches the DOM or the clock.

import { CATCH_ALL_SCENARIO, type ActionInfo, type Scenario, type ScenarioListItem } from '@contracts';

/** An @mention starts a word: "frontdesk@example.com" mentions nothing. The server's rule (assistant/scenarios.ts). */
const MENTION = /(?<![\p{L}\p{N}_.@-])@([a-z][a-z0-9_]{0,63})/gu;
const TYPING = /(?<![\p{L}\p{N}_.@-])@([A-Za-z][A-Za-z0-9_]{0,63})?$/u;
const KEY = /^[a-z][a-z0-9_]{1,47}$/;

/** The @action names in the steps, in order, each once. */
export function mentionsIn(steps: string): string[] {
  return [...new Set([...steps.matchAll(MENTION)].map((m) => m[1] as string))];
}

/** The @word being typed at the caret: where its @ is and what follows the @ up to the caret. */
export function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const m = TYPING.exec(text.slice(0, caret));
  return m ? { start: m.index, query: m[1] ?? '' } : null;
}

/** The picker's rows: built-in steps first, then the practice's actions; inside each, names that start with the query before names that only hold it. */
export function pickerOptions(actions: ActionInfo[], query: string): ActionInfo[] {
  const q = query.toLowerCase();
  const rank = (a: ActionInfo): number => (a.group === 'builtin' ? 0 : 2) + (a.name.startsWith(q) ? 0 : 1);
  return actions
    .filter((a) => a.name.includes(q))
    .map((a, i) => ({ a, i }))
    .sort((x, y) => rank(x.a) - rank(y.a) || x.i - y.i)
    .map((x) => x.a);
}

/** Replaces the typed `@query` with `@name ` and puts the caret after it. A space already there is kept, not doubled. */
export function insertMention(text: string, at: { start: number; query: string }, name: string): { text: string; caret: number } {
  const suffix = text.slice(at.start + 1 + at.query.length);
  const spaced = /^\s/.test(suffix);
  const inserted = spaced ? `@${name}` : `@${name} `;
  return { text: text.slice(0, at.start) + inserted + suffix, caret: at.start + inserted.length + (spaced ? 1 : 0) };
}

export interface StepLine {
  n: number;
  parts: ({ text: string } | { action: string; known: boolean })[];
}

/** The steps as numbered lines, each split into text and action chips. `known` names the catalog's actions; any other mention is marked unknown. */
export function stepLines(steps: string, known: readonly string[]): StepLine[] {
  const lines = steps.split(/\r\n?|\n/).filter((l) => l.trim() !== '');
  return lines.map((line, i) => {
    const numbered = /^\s*(\d{1,3})[.)]\s+(.*)$/.exec(line);
    const rest = numbered ? (numbered[2] as string) : line.trim();
    const parts: StepLine['parts'] = [];
    let at = 0;
    for (const m of rest.matchAll(MENTION)) {
      if (m.index > at) parts.push({ text: rest.slice(at, m.index) });
      parts.push({ action: m[1] as string, known: known.includes(m[1] as string) });
      at = m.index + m[0].length;
    }
    if (at < rest.length) parts.push({ text: rest.slice(at) });
    return { n: numbered ? Number(numbered[1]) : i + 1, parts };
  });
}

/** The form's refusals, by field, in the server's terms (assistant/scenarioRoutes.ts). The outbound checks are the server's alone. */
export function scenarioErrors(
  f: Scenario,
  ctx: { actions: ActionInfo[]; teams: string[]; isNew: boolean; keys: string[] },
): Partial<Record<keyof Scenario, string>> {
  const errors: Partial<Record<keyof Scenario, string>> = {};
  if (ctx.isNew) {
    if (!KEY.test(f.key) || /\d{7,}/.test(f.key)) errors.key = 'Use 2 to 48 characters: a lower-case letter, then letters, digits or _.';
    else if (ctx.keys.includes(f.key)) errors.key = 'Another scenario already has this key.';
  }
  const title = f.title.trim();
  if (title.length < 1 || title.length > 80) errors.title = 'Give it a title of 1 to 80 characters.';
  const when = f.when_applies.trim();
  if (when.length < 1 || when.length > 300) errors.when_applies = 'Say when it applies, in 1 to 300 characters.';
  const mentioned = mentionsIn(f.steps);
  const unknown = mentioned.filter((name) => !ctx.actions.some((a) => a.name === name));
  if (f.steps.length < 1 || f.steps.length > 4000) errors.steps = 'Write 1 to 4000 characters of steps.';
  else if (unknown.length > 0) errors.steps = `Not an action: ${unknown.map((n) => `@${n}`).join(', ')}.`;
  if (f.team_key === null || !ctx.teams.includes(f.team_key)) errors.team_key = 'Choose a team.';
  if (f.holding !== null && f.policy !== 'human') errors.holding = 'A holding message is only for scenarios that hand to a person.';
  if (f.completes_with !== null && !mentioned.includes(f.completes_with)) errors.completes_with = 'Mention this action in a step first.';
  if (f.channels.length === 0) errors.channels = 'Pick at least one channel.';
  if (f.openers.length > 5 || f.openers.some((o) => o.trim().length < 1 || o.trim().length > 160)) errors.openers = 'Up to 5 openers, each 1 to 160 characters.';
  return errors;
}

/** A key for a new scenario from its title: lower-case words joined by underscores, starting with a letter, at most 48 characters. */
export function keyFromTitle(title: string): string {
  return title
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^[^a-z]+/, '')
    .slice(0, 48)
    .replace(/_+$/, '');
}

/** The list card's mono line: how many actions and runs, or Off. */
export function listLine(s: ScenarioListItem): string {
  const rest = s.key === CATCH_ALL_SCENARIO;
  if (!s.enabled) return rest ? 'Off · unplaced messages become drafts' : 'Off';
  const n = s.actions.length;
  return `${rest ? 'Catch-all · ' : ''}${n} ${n === 1 ? 'action' : 'actions'} · ${s.runs_this_week} ${s.runs_this_week === 1 ? 'run' : 'runs'} this week`;
}

export type ChannelKey = Scenario['channels'][number];
export type HoldingKey = NonNullable<Scenario['holding']>;

/** The channels' names, as staff read them. A scenario's `channels` list is these keys. */
export const CHANNEL_LABELS: Record<ChannelKey, string> = {
  sms: 'SMS',
  whatsapp: 'WhatsApp',
  email: 'Email',
  webchat: 'Website chat',
  voice: 'Voice',
  social: 'Social',
  form: 'Web form',
};

/** The fixed messages a hand-off may send, by name (FD-27's message keys). */
export const HOLDING_LABELS: Record<HoldingKey, string> = {
  emergency_911: 'Emergency: call 911',
  money_holding: 'Money questions',
  person_handoff: 'Asked for a person',
  prescription_handoff: 'Prescriptions',
  complaint_handoff: 'Complaints',
  clinical_handoff: 'Clinical questions',
  blocked_reply: 'Held reply',
};

/** "SMS · Website chat"; every channel, or none, reads as any channel. */
export function channelsLine(channels: Scenario['channels']): string {
  if (channels.length === 0 || channels.length >= Object.keys(CHANNEL_LABELS).length) return 'any channel';
  return channels.map((c) => CHANNEL_LABELS[c]).join(' · ');
}

/** Who may use an action, in the picker's words: empty for one every patient and channel may use. */
export function whoMayUse(a: ActionInfo): string {
  const tiers = [...a.tiers].sort().join(',');
  const channels = [...a.channels].sort().join(',');
  const who: string[] = [];
  if (tiers === 'verified') who.push('Needs a verified patient');
  else if (tiers === 'unknown') who.push('Not yet a patient');
  else if (tiers === 'unverified,verified') who.push('Needs a known patient');
  if (channels === 'phone') who.push('Text or call only');
  else if (channels === 'other') who.push('Chat or email only');
  return who.join(' · ');
}

/** Fields a refusal can name that the form has. */
const FORM_FIELDS: readonly (keyof Scenario)[] = ['key', 'title', 'when_applies', 'steps', 'policy', 'team_key', 'priority', 'holding', 'completes_with', 'channels', 'openers', 'enabled'];

const FIELD_REFUSALS: Partial<Record<keyof Scenario, string>> = {
  key: 'This key is not allowed.',
  title: 'Give it a title of 1 to 80 characters.',
  when_applies: 'Say when it applies, in 1 to 300 characters.',
  steps: 'Write 1 to 4000 characters of steps.',
  policy: 'Choose how it is handled.',
  team_key: 'Choose a team that exists.',
  holding: 'A holding message is only for scenarios that hand to a person.',
  completes_with: 'Mention this action in a step first.',
  channels: 'Pick at least one channel.',
  openers: 'Up to 5 openers, each 1 to 160 characters.',
};

const UNSAFE_WORDS: Record<string, string> = {
  amount: 'an amount',
  diagnosis: 'a diagnosis',
  necessity: 'a claim that treatment is needed',
  guarantee: 'a promise about coverage or results',
  impersonation: 'a claim to be a person',
};

/**
 * The server's refusal as form errors: each beside its field, in words. The server names fields and check keys only, so
 * nothing the person typed comes back. What has no field of its own is a general message.
 */
export function serverErrors(code: string, message: string | undefined): { fields: Partial<Record<keyof Scenario, string>>; general: string | null } {
  const only = (field: keyof Scenario, text: string) => ({ fields: { [field]: text } as Partial<Record<keyof Scenario, string>>, general: null });
  switch (code) {
    case 'unknown_action':
      return only('steps', 'A step mentions an action the assistant does not have. Pick actions from the list after typing @.');
    case 'unknown_team':
      return only('team_key', FIELD_REFUSALS.team_key as string);
    case 'holding_not_human':
      return only('holding', FIELD_REFUSALS.holding as string);
    case 'completes_with_not_in_steps':
      return only('completes_with', FIELD_REFUSALS.completes_with as string);
    case 'scenario_exists':
      return only('key', 'Another scenario already has this key.');
    case 'steps_unsafe': {
      const checks = /\(checks: ([a-z_, ]+)\)/.exec(message ?? '')?.[1]?.split(', ') ?? [];
      const named = checks.map((c) => UNSAFE_WORDS[c]).filter((w): w is string => w !== undefined);
      return only('steps', `These steps would teach the assistant to say something it must not${named.length > 0 ? `: ${named.join(', ')}` : ''}. Take it out; the practice's staff say it.`);
    }
    case 'invalid_request': {
      const names = (/^invalid: (.+)$/.exec(message ?? '')?.[1] ?? '').split(', ') as (keyof Scenario)[];
      const fields: Partial<Record<keyof Scenario, string>> = {};
      for (const f of names) if (FORM_FIELDS.includes(f)) fields[f] = FIELD_REFUSALS[f] ?? 'Check this field.';
      return Object.keys(fields).length > 0 ? { fields, general: null } : { fields: {}, general: 'The server did not accept this scenario.' };
    }
    case 'scenario_in_use':
      return { fields: {}, general: 'The assistant has already used this scenario, so it stays. Turn it off instead.' };
    case 'scenario_reserved':
      return { fields: {}, general: "The assistant's own code reads this scenario, so it cannot be deleted. Turn it off instead." };
    case 'not_found':
      return { fields: {}, general: 'This scenario is gone. Reload the page.' };
    default:
      return { fields: {}, general: null };
  }
}

export type PolicyKey = Scenario['policy'];
export type PriorityKey = Scenario['priority'];
export type CompletingKey = NonNullable<Scenario['completes_with']>;

/** The writes a scenario can be finished by: code runs one after each round once its steps have done their part. */
export const COMPLETING_ACTIONS: readonly CompletingKey[] = ['book_slot', 'reschedule_visit', 'cancel_visit', 'confirm_visit', 'add_to_waitlist', 'create_records_request'];

export const POLICY_CHOICES: { value: PolicyKey; label: string; hint: string }[] = [
  { value: 'auto', label: 'Auto', hint: 'Answers and acts on its own' },
  { value: 'draft', label: 'Draft', hint: 'Writes a draft staff approve' },
  { value: 'human', label: 'Human', hint: 'Hands to a person with a holding message' },
];

export const PRIORITY_LABELS: Record<PriorityKey, string> = { urgent: 'Urgent', high: 'High', normal: 'Normal', low: 'Low' };

/** A scenario to start the editor from: auto, on, nothing chosen yet. */
export const BLANK_SCENARIO: Scenario = {
  key: '',
  title: '',
  when_applies: '',
  steps: '',
  policy: 'auto',
  team_key: null,
  priority: 'normal',
  holding: null,
  completes_with: null,
  channels: ['sms', 'webchat'],
  openers: [],
  enabled: true,
};
