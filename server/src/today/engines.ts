// "Your engines" (plan FD-58, spec §6.11): the lines of Today's three cards, each Live, Setting up or Available, derived
// from the install's configuration. One entry per line, trailing commas: this file merges with git's union driver, and
// later tasks (FD-59, FD-65, FD-70, FD-74, FD-77, FD-122) add or replace a line.

import { listScenarios } from '../assistant/scenarios.js';
import { getVoiceSettings, voiceReadiness } from '../calls/coverage.js';
import { callStats } from '../calls/read.js';
import {
  PRACTICE_TIME_ZONE,
  type CadenceKind,
  type EngineLine,
  type EngineState,
  type TodayEngine,
  type TodayExtras,
  type VoiceCoverage,
} from '../contracts.js';
import type { AppDeps } from '../deps.js';
import { localParts, zonedInstant } from '../lib/time.js';
import { llmKeySet } from '../llm/index.js';
import { getPracticeProfile } from '../practice/profile.js';
import { reviewFacts, type ReviewFacts } from '../reputation/store.js';
import { visibilityFacts, type VisibilityFacts } from '../visibility/store.js';
import { websiteFacts, type WebsiteFacts } from '../booking/staffRoutes.js';
import { workflowSummary } from '../workflows/live.js';
import { huddleFacts, huddleLine, type HuddleFacts } from './reports.js';
import { socialFacts, type SocialFacts } from '../social/accounts.js';

// Moved to llm/index.ts so calls/coverage.ts need not import Today; kept here for its importers (ask/answer.ts).
export { llmKeySet };

/** What a line reads its state from. Loaded once per page. */
export interface EngineFacts {
  /** an enabled SMS channel */
  smsChannel: boolean;
  /** the configured provider has a key */
  llmKey: boolean;
  /** the voice agent's line: an enabled voice channel, its coverage, and the day's calls it answered and booked */
  voice: { channel: boolean; coverage: VoiceCoverage; agent_answered: number; booked: number };
  /** enabled scenarios whose policy is `auto` */
  autoScenarios: number;
  /** a cadence kind's workflows: today's numbers over the `on` ones, and the first off one's banner */
  cadence: Readonly<Record<CadenceKind, CadenceFacts>>;
  /** the exception pattern's workflows, and the open exception items */
  exceptions: { checks: number; on: number; open: number };
  huddle: HuddleFacts;
  /** a `reviews` connector, its connected platforms, their average and the reviews that need a reply (FD-70) */
  reviews: ReviewFacts;
  /** a `social` connector, its connected and routed accounts, and the posts published in the last 7 days (FD-77) */
  social: SocialFacts;
  /** a `visibility` connector, a sync in the last 2 days, and its average Google position and answers owned (FD-74) */
  visibility: VisibilityFacts;
  /** a published page, a self-bookable type and this practice week's online bookings (FD-69) */
  website: WebsiteFacts;
}
export interface CadenceFacts {
  state: 'on' | 'off' | 'none';
  /** the key of the workflow the line links to: the first that is on, else the first */
  key: string | null;
  sent: number;
  replied: number;
  booked: number;
  banner: string | null;
}

export interface EngineCapability {
  key: string;
  engine: TodayEngine['key'];
  label: string;
  href: string | null;
  state(c: EngineFacts): { state: EngineState; detail: string | null; href?: string };
}

/** A cadence kind's line: Live with today's numbers when a workflow of the kind is on, Setting up when they are all off. */
function cadenceLine(key: string, kind: CadenceKind, label: string): EngineCapability {
  return {
    key,
    engine: kind === 'speed_to_lead' ? 'gtm' : 'growth',
    label,
    href: '/workflows',
    state(c) {
      const k = c.cadence[kind];
      const href = k.key === null ? undefined : `/workflows/${k.key}`;
      if (k.state === 'on') return { state: 'live', detail: `${k.sent} sent · ${k.replied} replied · ${k.booked} booked today`, ...(href ? { href } : {}) };
      if (k.state === 'off') return { state: 'setting_up', detail: k.banner, ...(href ? { href } : {}) };
      return { state: 'available', detail: null };
    },
  };
}

/** Both of two things are Live; one is Setting up; neither is Available. */
const both = (a: boolean, b: boolean): { state: EngineState; detail: null } => ({ state: a && b ? 'live' : a || b ? 'setting_up' : 'available', detail: null });

// One entry per line, trailing commas.
export const ENGINE_CAPABILITIES: readonly EngineCapability[] = [
  { key: 'texts_chat', engine: 'gtm', label: 'Texts and web chat answered', href: '/assistant/setup', state: (c) => both(c.smsChannel, c.llmKey) },
  {
    key: 'calls',
    engine: 'gtm',
    label: 'Calls answered by the voice agent',
    href: '/calls',
    // Live needs the line, a coverage that answers and a model; with the line but not those, Setting up; no line, Available.
    state: (c) => ({
      state: !c.voice.channel ? 'available' : c.voice.coverage !== 'off' && c.llmKey ? 'live' : 'setting_up',
      detail: c.voice.channel ? `${c.voice.agent_answered} answered · ${c.voice.booked} booked today` : null,
    }),
  },
  cadenceLine('speed_to_lead', 'speed_to_lead', 'Speed-to-lead follow-up'),
  {
    key: 'website',
    engine: 'gtm',
    label: 'Website and booking',
    href: null,
    // FD-69: Live with a published page and a type patients book themselves; Setting up with pages but no such type.
    state: (c) =>
      !c.website.published
        ? { state: 'available', detail: null }
        : !c.website.selfBookable
          ? { state: 'setting_up', detail: null }
          : { state: 'live', detail: `${c.website.bookedThisWeek} online booking${c.website.bookedThisWeek === 1 ? '' : 's'} this week` },
  },
  {
    key: 'reputation',
    engine: 'gtm',
    label: 'Reviews and reputation',
    href: null,
    // Live with the connector and a connected platform, Setting up with the connector alone, Available without it.
    state: (c) =>
      !c.reviews.connector
        ? { state: 'available', detail: null }
        : {
            state: c.reviews.connected > 0 ? 'live' : 'setting_up',
            detail: c.reviews.average === null ? null : `${c.reviews.average}★ · ${c.reviews.needs_reply} need a reply`,
            href: '/reputation',
          },
  },
  // FD-77: Live with a connected account routed to the Inbox, Setting up with the connector alone, Available without it.
  { key: 'social', engine: 'gtm', label: 'Social accounts', href: null, state: (c) => (!c.social.connector ? { state: 'available', detail: null } : { state: c.social.routed > 0 ? 'live' : 'setting_up', detail: `${c.social.connected} connected · ${c.social.posts_week} posts this week`, href: '/content/accounts' }) },
  cadenceLine('recall', 'recall', 'Recall'),
  cadenceLine('treatment', 'treatment', 'Treatment follow-up'),
  cadenceLine('balance', 'balance', 'Balance reminders'),
  cadenceLine('reactivation', 'reactivation', 'Reactivation'),
  cadenceLine('no_show', 'no_show', 'No-show follow-up'),
  cadenceLine('review', 'review', 'Review requests'),
  { key: 'front_desk', engine: 'automation', label: 'AI front desk', href: '/assistant/scenarios', state: (c) => both(c.llmKey, c.autoScenarios > 0) },
  {
    key: 'exceptions',
    engine: 'automation',
    label: 'Exceptions',
    href: '/workflows',
    state: (c) => ({
      state: c.exceptions.on > 0 ? 'live' : c.exceptions.checks > 0 ? 'setting_up' : 'available',
      detail: `${c.exceptions.on} of ${c.exceptions.checks} checks on · ${c.exceptions.open} open`,
    }),
  },
  { key: 'morning_huddle', engine: 'automation', label: 'Morning huddle and reports', href: '/workflows', state: (c) => huddleLine(c.huddle) },
  { key: 'ask_ai', engine: 'automation', label: 'Ask AI ⌘K', href: '/assistant', state: (c) => ({ state: c.llmKey ? 'live' : 'available', detail: null }) },
  {
    key: 'visibility',
    engine: 'gtm',
    label: 'Local search visibility',
    href: '/campaigns/seo',
    // Live with the connector and a sync in the last 2 days, Setting up with the connector alone, Available without it.
    state: (c) => ({
      state: !c.visibility.connector ? 'available' : c.visibility.fresh ? 'live' : 'setting_up',
      detail: c.visibility.connector && c.visibility.fresh ? `Avg. Google position ${c.visibility.position ?? '—'} · ${c.visibility.owned ?? 0} answers owned` : null,
    }),
  },
];

const CARDS: readonly Pick<TodayEngine, 'key' | 'number' | 'name'>[] = [
  { key: 'gtm', number: '01', name: 'GTM Foundation' },
  { key: 'growth', number: '02', name: 'Growth & Scale' },
  { key: 'automation', number: '03', name: 'AI Automation' },
];

const KINDS: readonly CadenceKind[] = ['speed_to_lead', 'treatment', 'recall', 'no_show', 'balance', 'reactivation', 'review'];

export function engineFacts(deps: AppDeps, now: Date): EngineFacts {
  const { db } = deps;
  const today = localParts(now, PRACTICE_TIME_ZONE).date;
  const results = new Map(workflowSummary(db, zonedInstant(today, '00:00', PRACTICE_TIME_ZONE)).map((r) => [r.key, r]));
  const rows = db.prepare("SELECT key, kind, status, banner FROM workflows WHERE pattern = 'cadence' AND status != 'archived' ORDER BY id").all() as {
    key: string;
    kind: CadenceKind;
    status: 'on' | 'off';
    banner: string | null;
  }[];
  const cadence = Object.fromEntries(
    KINDS.map((kind) => {
      const own = rows.filter((r) => r.kind === kind);
      const on = own.filter((r) => r.status === 'on');
      const sum = (f: 'sent' | 'replied' | 'booked'): number => on.reduce((n, r) => n + (results.get(r.key)?.[f] ?? 0), 0);
      const facts: CadenceFacts = {
        state: on.length > 0 ? 'on' : own.length > 0 ? 'off' : 'none',
        key: (on[0] ?? own[0])?.key ?? null,
        sent: sum('sent'),
        replied: sum('replied'),
        booked: sum('booked'),
        banner: own.find((r) => r.banner !== null)?.banner ?? null,
      };
      return [kind, facts];
    }),
  ) as Record<CadenceKind, CadenceFacts>;
  const day = callStats(db, { from: today, to: today }, getPracticeProfile(db, deps.log));
  const exc = db.prepare("SELECT COUNT(*) AS checks, COALESCE(SUM(status = 'on'), 0) AS on_count FROM workflows WHERE pattern = 'exception' AND status != 'archived'").get() as {
    checks: number;
    on_count: number;
  };
  return {
    smsChannel: db.prepare("SELECT 1 FROM integrations WHERE kind = 'channel' AND role = 'sms' AND enabled = 1 LIMIT 1").get() !== undefined,
    llmKey: llmKeySet(deps),
    voice: { channel: voiceReadiness(deps).channel, coverage: getVoiceSettings(db).coverage, agent_answered: day.agent_answered, booked: day.booked },
    autoScenarios: listScenarios(db).filter((s) => s.enabled && s.policy === 'auto').length,
    cadence,
    exceptions: {
      checks: exc.checks,
      on: exc.on_count,
      open: db.prepare("SELECT COUNT(*) FROM conversations WHERE kind = 'operations' AND ops_type LIKE 'exc!_%' ESCAPE '!' AND status != 'resolved'").pluck().get() as number,
    },
    huddle: huddleFacts(db, now),
    reviews: reviewFacts(db, now),
    social: socialFacts(db, now),
    visibility: visibilityFacts(db, now),
    website: websiteFacts(db, now),
  };
}

/** The three cards and how many lines are Live: "{n} engines live across your practice". */
export function enginesFor(deps: AppDeps, now: Date): TodayExtras['engines'] {
  const facts = engineFacts(deps, now);
  const lines = ENGINE_CAPABILITIES.map((cap): EngineLine & { engine: TodayEngine['key'] } => {
    const { state, detail, href } = cap.state(facts);
    return { engine: cap.engine, key: cap.key, label: cap.label, state, detail, href: href ?? cap.href };
  });
  const cards = CARDS.map((card): TodayEngine => ({ ...card, lines: lines.filter((l) => l.engine === card.key).map(({ engine: _engine, ...line }) => line) }));
  return { cards, live_total: lines.filter((l) => l.state === 'live').length };
}
