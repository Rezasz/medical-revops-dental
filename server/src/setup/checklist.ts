// The setup checklist (spec §6.11 Setup; plan FD-81): six steps of items, each computed from the real configuration at the
// moment it is read, never stored as ticked. One item per line, in the order the page shows them; a later task adds one
// line. Where an item measures what an FD-40 check measures it calls that check's `run` (fromSetupCheck), so the
// checklist and the assistant's score never disagree. `run` reads the store and the in-memory registries only: it never
// calls a connector, a channel provider or the model. A detail is counts, keys and names of providers or teams, never a
// setting's value.

import { channelOffer } from '../channels/registry.js';
import { getGuardrailToggles } from '../assistant/settings.js';
import { SETUP_CHECKS } from '../assistant/setupScore.js';
import { getCallbackHours } from '../callbacks/book.js';
import { CALLBACK_TEAMS } from '../callbacks/offers.js';
import type { Channel, ChecklistItemId, ChecklistItemView, ChecklistStepId, ChecklistStepView, SetupChecklist } from '../contracts.js';
import { TARGETS_KEY } from '../conversations/promises.js';
import type { AppDeps } from '../deps.js';
import { catalogProviders } from '../integrations/catalog.js';
import { getIntegration } from '../integrations/store.js';
import { getReviewLinkSettings, linkablePlatforms } from '../reputation/requests.js';
import { listPages } from '../site/store.js';
import { listTriggers } from '../site/triggers.js';
import { getWorkflow } from '../workflows/store.js';

type Fix = { path: string; label: string } | null;

export interface ChecklistItem {
  id: ChecklistItemId;
  step: ChecklistStepId;
  label: string;
  /** an optional item never counts, done or not */
  optional?: boolean;
  badge?: 'no_baa';
  fix: Fix;
  /** reads the store and in-memory registries only */
  run(deps: AppDeps): { done: boolean; detail: string };
}

export const CHECKLIST_STEPS: readonly { id: ChecklistStepId; title: string; blurb: string }[] = [
  { id: 'channels', title: 'Connect channels', blurb: 'Every way patients reach you, in one shared inbox.' },
  { id: 'teach', title: 'Teach your assistant', blurb: 'Who it is, what it knows, how it speaks.' },
  { id: 'scenarios', title: 'Build scenarios', blurb: 'What to do in each situation, using Dentrix.' },
  { id: 'route', title: 'Route and track', blurb: 'The right person, a clock running, one click to finish.' },
  { id: 'reach', title: 'Reach out', blurb: 'Start the conversation. Same assistant, same rules.' },
  { id: 'prove', title: 'Prove it', blurb: 'A passing test suite on your current setup.' },
];

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const done = (detail: string) => ({ done: true, detail });
const undone = (detail: string) => ({ done: false, detail });
const classOf = (err: unknown): string => (err instanceof Error ? err.constructor.name : typeof err);

/**
 * An FD-40 check's `run`, and its fix unless `over` gives another (a null one included). `over.label` is not read: the
 * item states its own label.
 */
export function fromSetupCheck(id: string, over?: Partial<Pick<ChecklistItem, 'label' | 'fix'>>): Pick<ChecklistItem, 'run' | 'fix'> {
  const check = SETUP_CHECKS.find((c) => c.id === id);
  if (!check) throw new Error(`no setup check ${id}`);
  return { run: (deps) => check.run(deps), fix: over !== undefined && 'fix' in over ? (over.fix ?? null) : check.fix };
}

const integrations: Fix = { path: '/settings/integrations#ig-channels', label: 'Settings → Integrations' };
const practiceSystems: Fix = { path: '/settings/integrations#ig-practice', label: 'Settings → Integrations' };

/** The channel's provider by its catalog label, never the integration's own name: an admin typed that. */
function channelDetail(deps: AppDeps, channel: Channel): { offered: boolean; detail: string } {
  const offer = channelOffer(deps.channels, channel);
  if (offer === null) return { offered: false, detail: 'Not connected' };
  const view = getIntegration(deps.db, offer.integrationId);
  const label = view === null ? undefined : catalogProviders('channels').find((p) => p.provider === view.provider)?.label;
  return { offered: true, detail: label ?? 'Connected' };
}

const channelRun =
  (channel: Channel) =>
  (deps: AppDeps): { done: boolean; detail: string } => {
    const { offered, detail } = channelDetail(deps, channel);
    return { done: offered, detail };
  };

const SYSTEM_ROLES = ['eligibility', 'payer_portal', 'referral_network'] as const;

/** A day with at least one `[from, to)` range. */
const hasRange = (days: Record<string, unknown[] | undefined>): boolean => Object.values(days).some((ranges) => (ranges?.length ?? 0) > 0);

// One item per line, in the order the page shows them.
export const CHECKLIST_ITEMS: readonly ChecklistItem[] = [
  {
    id: 'webchat',
    step: 'channels',
    label: 'Website chat on your site',
    fix: { path: '/website', label: 'Website' },
    run: (deps) => {
      const published = listPages(deps.db).filter((p) => p.published !== null).length;
      return { done: channelOffer(deps.channels, 'webchat') !== null && published > 0, detail: plural(published, 'page') };
    },
  },
  { id: 'sms', step: 'channels', label: 'Texts (SMS)', fix: integrations, run: channelRun('sms') },
  { id: 'voice', step: 'channels', label: 'Phone line', fix: integrations, run: channelRun('voice') },
  { id: 'email', step: 'channels', label: 'Email', fix: integrations, run: channelRun('email') },
  // WhatsApp's terms give no BAA (spec §6.2): it never counts, and is not for real patients.
  { id: 'whatsapp', step: 'channels', label: 'WhatsApp', optional: true, badge: 'no_baa', fix: integrations, run: channelRun('whatsapp') },

  { id: 'practice', step: 'teach', label: 'Practice details and hours', ...fromSetupCheck('practice') },
  {
    id: 'persona',
    step: 'teach',
    label: 'Name, job and a person to ask for',
    fix: fromSetupCheck('persona').fix,
    run: (deps) => {
      const results = [fromSetupCheck('persona').run(deps), fromSetupCheck('human').run(deps)];
      return { done: results.every((r) => r.done), detail: (results.find((r) => !r.done) ?? results[0]!).detail };
    },
  },
  { id: 'greetings', step: 'teach', label: 'Greetings', ...fromSetupCheck('greetings') },
  {
    id: 'guardrails',
    step: 'teach',
    label: 'Every guardrail on',
    fix: { path: '/assistant/guardrails', label: 'Assistant → Guardrails' },
    run: ({ db }) => {
      const off = getGuardrailToggles(db).off.length;
      return { done: off === 0, detail: off === 0 ? 'All on' : `${off} off` };
    },
  },
  { id: 'knowledge', step: 'teach', label: 'Practice documents', ...fromSetupCheck('knowledge') },

  { id: 'dentrix', step: 'scenarios', label: 'Connect Dentrix', ...fromSetupCheck('dentrix', { fix: practiceSystems }) },
  {
    id: 'systems',
    step: 'scenarios',
    label: 'Eligibility, payer portals, referrals',
    fix: practiceSystems,
    run: ({ connectors }) => {
      const connected = SYSTEM_ROLES.filter((role) => connectors.forRole(role) !== null).length;
      return { done: connected === SYSTEM_ROLES.length, detail: `${connected} of ${SYSTEM_ROLES.length} connected` };
    },
  },
  { id: 'scenarios', step: 'scenarios', label: 'Scenarios on', ...fromSetupCheck('scenarios') },
  { id: 'playground', step: 'scenarios', label: 'Tried in the Playground', ...fromSetupCheck('playground') },

  { id: 'teams', step: 'route', label: 'A team for every handoff', ...fromSetupCheck('teams') },
  {
    id: 'promises',
    step: 'route',
    label: 'Reply-time promises',
    fix: { path: '/settings/inbox#reply-time-promises', label: 'Settings → Reply-time promises' },
    // Stored, not only the code's default: getPromiseTargets answers the default for an absent row, so the row is asked for.
    run: ({ db }) => (db.prepare('SELECT 1 FROM settings WHERE key = ?').get(TARGETS_KEY) !== undefined ? done('Saved') : undone('Using the defaults')),
  },
  {
    id: 'callbacks',
    step: 'route',
    label: 'Callback hours',
    fix: { path: '/settings/inbox#callback-hours', label: 'Settings → Callback hours' },
    run: ({ db }) => {
      const { teams } = getCallbackHours(db);
      const missing = CALLBACK_TEAMS.filter((key) => !Object.hasOwn(teams, key) || !hasRange(teams[key]!.days));
      return missing.length === 0 ? done('Set') : undone(missing.join(', '));
    },
  },

  {
    id: 'recall',
    step: 'reach',
    label: 'Recall is on',
    fix: { path: '/workflows', label: 'Workflows' },
    run: ({ db }) => (getWorkflow(db, 'recall')?.status === 'on' ? done('On') : undone('Off')),
  },
  {
    id: 'bubble',
    step: 'reach',
    label: 'A website bubble',
    fix: { path: '/campaigns/live_chat', label: 'Campaigns → Live chat' },
    run: ({ db }) => {
      const on = listTriggers(db).filter((t) => t.enabled).length;
      return { done: on > 0, detail: `${on} on` };
    },
  },
  {
    id: 'reviews',
    step: 'reach',
    label: 'Your review link',
    fix: { path: '/reputation/requests', label: 'Reputation → Requests' },
    run: ({ db }) => {
      // A saved platform a link can point at now: connected, with the review URL a patient writes on.
      const linkable = linkablePlatforms(db);
      const linked = getReviewLinkSettings(db).platforms.some((p) => linkable.has(p));
      return { done: linked, detail: getWorkflow(db, 'review_requests')?.status === 'on' ? 'requests on' : 'requests off' };
    },
  },

  { id: 'prove', step: 'prove', label: 'Proven by a test suite', ...fromSetupCheck('prove') },
];

/** An item that throws is not done, as FD-40's runCheck does; the log carries its id and the error's class only. */
function runItem(deps: AppDeps, item: ChecklistItem): ChecklistItemView {
  const view = { id: item.id, label: item.label, optional: item.optional === true, badge: item.badge ?? null, fix: item.fix };
  try {
    return { ...view, ...item.run(deps) };
  } catch (err) {
    deps.log.warn({ item: item.id, err: classOf(err) }, 'setup checklist item failed');
    return { ...view, done: false, detail: "Couldn't check" };
  }
}

/** One synchronous pass over the configuration. Counted items are the non-optional ones. */
export function setupChecklist(deps: AppDeps): SetupChecklist {
  const results = new Map(CHECKLIST_ITEMS.map((item) => [item.id, runItem(deps, item)]));
  const steps = CHECKLIST_STEPS.map((step, i): ChecklistStepView => {
    const items = CHECKLIST_ITEMS.filter((item) => item.step === step.id).map((item) => results.get(item.id)!);
    const counted = items.filter((item) => !item.optional);
    return { id: step.id, n: i + 1, title: step.title, blurb: step.blurb, items, done: counted.filter((item) => item.done).length, total: counted.length };
  });
  const first = steps.flatMap((s) => s.items).find((item) => !item.optional && !item.done);
  return {
    steps,
    done: steps.reduce((sum, s) => sum + s.done, 0),
    total: steps.reduce((sum, s) => sum + s.total, 0),
    next: first === undefined ? null : { id: first.id, label: first.label, fix: first.fix },
  };
}
