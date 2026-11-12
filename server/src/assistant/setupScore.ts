// The setup score (spec §6.6 "Setup"): a weighted list of checks over the real configuration, each undone one pointing
// at the screen that fixes it. One check per line, in the order the page shows them; FD-43 and FD-81 add theirs. A
// check's detail is counts, keys and names: never a setting's value, which is the practice's own words.

import { ACTIONS } from '../actions/catalog.js';
import type { Lang } from './guardrails/detect.js';
import type { SetupCheckView, SetupScore } from '../contracts.js';
import { listTeams } from '../conversations/teams.js';
import { listStaff } from '../db/agents.js';
import type { AppDeps } from '../deps.js';
import { listDocs } from '../knowledge/store.js';
import { now } from '../lib/clock.js';
import { getPracticeProfile } from '../practice/profile.js';
import { routingBoard } from '../routing/routes.js';
import { setupFingerprint } from '../suites/fingerprint.js';
import { listSuites, passedOnSetup } from '../suites/store.js';
import { BUILTIN_ACTIONS, listScenarios } from './scenarios.js';
import { DEFAULT_ASSISTANT_SETTINGS, getAssistantSettings } from './settings.js';

export interface SetupCheck {
  id: string;
  label: string;
  weight: number;
  /** null: nothing in the app fixes it yet */
  fix: { path: string; label: string } | null;
  run(deps: AppDeps): { done: boolean; detail: string };
}

const DAY_MS = 86_400_000;
const MIN_GUIDELINES = 2;
const MIN_SCENARIOS = 5;
const PLAYGROUND_DAYS = 30;
const LANGUAGE_NAMES: Record<Lang, string> = { en: 'English', es: 'Spanish' };
const PATIENT_CHANNELS = [
  { channel: 'sms', name: 'SMS' },
  { channel: 'whatsapp', name: 'WhatsApp' },
  { channel: 'email', name: 'email' },
] as const;

/** An enabled channel integration holds the role; WhatsApp is offered only while the business session is linked. */
function channelOffered(db: AppDeps['db'], waSessions: AppDeps['waSessions'], channel: (typeof PATIENT_CHANNELS)[number]['channel']): boolean {
  const enabled = db.prepare("SELECT 1 FROM integrations WHERE kind = 'channel' AND role = ? AND enabled = 1").get(channel) !== undefined;
  return enabled && (channel !== 'whatsapp' || waSessions.status('business').status === 'linked');
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const done = (detail: string) => ({ done: true, detail });
const undone = (detail: string) => ({ done: false, detail });
const stillDefault = (names: string[]) => undone(`Still the default: ${names.join(', ')}`);

const who = { path: '/assistant/setup#who', label: 'Setup → Who it is' };

/** One check per line, in display order; the weights add to 100. */
export const SETUP_CHECKS: readonly SetupCheck[] = [
  {
    id: 'persona',
    label: 'Name and job',
    weight: 10,
    fix: who,
    run: ({ db }) => {
      const s = getAssistantSettings(db);
      const same = [s.name === DEFAULT_ASSISTANT_SETTINGS.name && 'name', s.job === DEFAULT_ASSISTANT_SETTINGS.job && 'job'].filter((n): n is string => n !== false);
      return same.length === 0 ? done('Name and job set') : stillDefault(same);
    },
  },
  {
    id: 'human',
    label: 'A person patients can ask for',
    weight: 5,
    fix: who,
    run: ({ db }) =>
      getAssistantSettings(db).human_name === DEFAULT_ASSISTANT_SETTINGS.human_name ? stillDefault(['human contact']) : done('Human contact set'),
  },
  {
    id: 'guidelines',
    label: 'Response guidelines',
    weight: 5,
    fix: who,
    run: ({ db }) => {
      const n = getAssistantSettings(db).guidelines.length;
      return n >= MIN_GUIDELINES ? done(`${n} guidelines`) : undone(`${n} of ${MIN_GUIDELINES} needed`);
    },
  },
  {
    id: 'greetings',
    label: 'Greetings for your practice',
    weight: 5,
    fix: { path: '/assistant/setup#greetings', label: 'Setup → Greetings' },
    run: ({ db }) => {
      const g = getAssistantSettings(db).greetings;
      const d = DEFAULT_ASSISTANT_SETTINGS.greetings;
      const same = [g.text === d.text && 'text', g.chat === d.chat && 'chat', g.after_hours === d.after_hours && 'after hours'].filter((n): n is string => n !== false);
      return same.length === 0 ? done('Text, chat and after hours set') : stillDefault(same);
    },
  },
  {
    id: 'practice',
    label: 'Practice details',
    weight: 10,
    fix: { path: '/assistant/setup#practice', label: 'Setup → Your practice' },
    run: ({ db }) => {
      const p = getPracticeProfile(db);
      const open = Object.values(p.hours).filter((h) => h !== null).length;
      const problems = [p.phone.trim() === '' && 'No phone', p.address.line1.trim() === '' && 'No address line', open === 0 && 'No open day'].filter(
        (n): n is string => n !== false,
      );
      return problems.length === 0 ? done(plural(open, 'open day')) : undone(problems.join(' · '));
    },
  },
  {
    id: 'dentrix',
    label: 'Dentrix connected',
    weight: 10,
    fix: null,
    run: ({ connectors }) => {
      if (connectors.forRole('pms') === null) return undone('Not connected');
      const n = Object.keys(ACTIONS).filter((name) => !BUILTIN_ACTIONS.includes(name)).length;
      return done(`${n} actions available`);
    },
  },
  {
    id: 'channels',
    label: 'A patient channel connected',
    weight: 10,
    fix: null,
    run: ({ db, waSessions }) => {
      // Read from the store as the inbox's whatsappOffered does: only the gate asks the registry for a provider.
      const on = PATIENT_CHANNELS.filter((c) => channelOffered(db, waSessions, c.channel)).map((c) => c.name);
      return on.length > 0 ? done(on.join(', ')) : undone('None connected');
    },
  },
  {
    id: 'teams',
    label: 'A team for every handoff',
    weight: 10,
    fix: { path: '/settings/inbox#teams', label: 'Settings → Teams' },
    run: (deps) => {
      const { db } = deps;
      // The routing board already reads the scenarios and the switched-on cards as the engine routes them. A switched-off
      // scenario hands nothing anywhere, so only an enabled one (or a card, which the board lists only when on) counts.
      const board = routingBoard(deps);
      const enabled = new Set(listScenarios(db).filter((s) => s.enabled).map((s) => s.key));
      const absent = board.missing.filter((m) => m.cards.length > 0 || m.scenarios.some((k) => enabled.has(k))).map((m) => m.team_key);
      const active = new Set(listStaff(db).filter((s) => s.active).map((s) => s.id));
      const members = new Map(listTeams(db).map((t) => [t.key, t.members]));
      const handed = board.teams.filter((t) => t.cards.length > 0 || t.scenarios.some((s) => s.enabled)).map((t) => t.key);
      const unstaffed = handed.filter((key) => !(members.get(key) ?? []).some((m) => active.has(m.staff_id))).sort();
      if (absent.length === 0 && unstaffed.length === 0) return done(`${plural(handed.length, 'team')} ready`);
      return undone(
        [absent.length > 0 && `No team: ${absent.join(', ')}`, unstaffed.length > 0 && `No active member: ${unstaffed.join(', ')}`]
          .filter((p): p is string => p !== false)
          .join(' · '),
      );
    },
  },
  {
    id: 'scenarios',
    label: 'Scenarios on',
    weight: 10,
    fix: { path: '/assistant/scenarios', label: 'Assistant → Scenarios' },
    run: ({ db }) => {
      const on = listScenarios(db).filter((s) => s.enabled);
      const count = (policy: string): number => on.filter((s) => s.policy === policy).length;
      const detail = `${count('auto')} auto · ${count('draft')} draft · ${count('human')} human`;
      return on.length >= MIN_SCENARIOS ? done(detail) : undone(detail);
    },
  },
  {
    id: 'knowledge',
    label: 'Practice documents',
    weight: 10,
    fix: { path: '/assistant/knowledge', label: 'Assistant → Knowledge' },
    run: ({ db }) => {
      // FD-39 decides what is out of date, from its own review dates and the clock; this only counts.
      const on = listDocs(db).filter((d) => d.enabled);
      if (on.length === 0) return undone('No enabled document');
      const stale = on.filter((d) => d.status === 'out_of_date').length;
      const detail = `${plural(on.length, 'enabled document')}${stale > 0 ? ` · ${stale} out of date` : ''}`;
      return stale === 0 ? done(detail) : undone(detail);
    },
  },
  {
    id: 'playground',
    label: 'Tried in the Playground',
    weight: 5,
    fix: { path: '/playground', label: 'Assistant → Playground' },
    run: ({ db }) => {
      const at = now();
      const since = new Date(at.getTime() - PLAYGROUND_DAYS * DAY_MS).toISOString();
      const tried = db.prepare('SELECT 1 FROM playground_turns WHERE created_at >= ? AND created_at <= ? LIMIT 1').get(since, at.toISOString()) !== undefined;
      return tried ? done(`Tried in the last ${PLAYGROUND_DAYS} days`) : undone(`Not tried in the last ${PLAYGROUND_DAYS} days`);
    },
  },
  {
    id: 'prove',
    label: 'Proven by a test suite',
    weight: 10,
    fix: { path: '/assistant/tests', label: 'Assistant → Tests' },
    run: ({ db }) => {
      const { languages } = getAssistantSettings(db);
      const suites = listSuites(db);
      const fingerprint = setupFingerprint(db);
      const proven = (lang: Lang): boolean => suites.some((s) => s.lang === lang && passedOnSetup(db, s.id, fingerprint));
      const missing = languages.filter((l) => !proven(l)).map((l) => LANGUAGE_NAMES[l]);
      return missing.length === 0 ? done(`${languages.map((l) => LANGUAGE_NAMES[l]).join(', ')} proven`) : undone(`Not yet proven: ${missing.join(', ')}`);
    },
  },
];

function runCheck(deps: AppDeps, c: SetupCheck): SetupCheckView {
  const view = { id: c.id, label: c.label, weight: c.weight, fix: c.fix };
  try {
    return { ...view, ...c.run(deps) };
  } catch (err) {
    // A broken source must not stop the score, and its message may carry what it read: the class is all that is logged.
    deps.log.warn({ check: c.id, err: err instanceof Error ? err.constructor.name : typeof err }, 'setup check failed');
    return { ...view, done: false, detail: "Couldn't check" };
  }
}

/** The score is the done weights, rounded, out of 100. */
export function setupScore(deps: AppDeps): SetupScore {
  const checks = SETUP_CHECKS.map((c) => runCheck(deps, c));
  const score = Math.round(checks.filter((c) => c.done).reduce((sum, c) => sum + c.weight, 0));
  return { score, max: 100, checks };
}
