import { createHash } from 'node:crypto';
import { freezeClock, makeDeps, repointMockConnectors, seedAgent, testEnv, tmpDb, tmpDbFrom, type CapturedLog, type TestDeps, type TmpDb } from './helpers.js';
import { seedConnectorsFromEnv } from '../src/connectors/seed.js';
import type { Db } from '../src/db/core.js';
import type { Env } from '../src/env.js';
import { listTeams, setTeamMembers } from '../src/conversations/teams.js';
import { runFullSync } from '../src/crm/sync.js';
import { seedForms } from '../src/forms/seed.js';
import { parseSettingsKey } from '../src/integrations/crypto.js';
import { addDays, type LocalDate } from '../src/lib/time.js';
import { adsModule } from '../src/mocks/ads/module.js';
import { dentrixModule } from '../src/mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../src/mocks/harness.js';
import { reviewsModule } from '../src/mocks/reviews/module.js';
import { socialModule } from '../src/mocks/social/module.js';
import { visibilityModule } from '../src/mocks/visibility/module.js';
import { syncReviews } from '../src/reputation/sync.js';
import { seedAtlanticSetup } from '../src/seed/atlanticSetup.js';
import { seedSite } from '../src/site/seed.js';
import { syncAccounts } from '../src/social/accounts.js';
import { seedWorkflows } from '../src/workflows/store.js';
import { buildHistoryContext } from '../src/demo/history/context.js';
import { planDay } from '../src/demo/history/run.js';
import type { HistoryAction, HistoryContext } from '../src/demo/history/types.js';

// A rig for the writer's tests (FD-78): the app over a real database and the in-process mock Dentrix, the mirror synced
// once and copied for every test, the Atlantic setup and workflows seeded, and invented staff on every team (the install
// seed's own members are real names, which a test never reads). It lives beside test/helpers.ts, outside src/: it starts the in-process mocks, which app code under src/ never imports.

export const TODAY = '2026-11-10'; // a Tuesday
/** 10:00 in Phoenix, the practice's zone (UTC-7 all year) */
export const NOW = `${TODAY}T10:00:00-07:00`;
export const ANCHOR = new Date(`${TODAY}T17:00:00.000Z`);
export const SEED = 20261110;

export interface HistoryRig {
  mocks: RunningMocks;
  env: Env;
  /** A copy of the synced database on its own deps; call cleanup() when done. */
  fresh(opts?: { env?: Partial<Env>; log?: CapturedLog }): { deps: TestDeps; cleanup(): Promise<void> };
  close(): Promise<void>;
}

/**
 * Freezes the clock at Tuesday 10:00, starts the mocks, syncs the mirror and seeds the setup. Call close() in afterAll.
 *
 * `growth: true` is the rig for the Growth parts (FD-102). On top of Dentrix it starts the `ads`, `reviews`, `social` and
 * `visibility` mocks, with every token and webhook secret their seeds need, and its template runs what boot runs before
 * the history: the site's and the forms' seeds, FD-70's review sync (no model is set, so a draft takes the template) and
 * FD-77's account sync. With no argument the rig is the one FD-78's tests and FD-79's bound test read, unchanged.
 */
export async function openHistoryRig(opts: { growth?: boolean } = {}): Promise<HistoryRig> {
  const growth = opts.growth === true;
  const restoreClock = freezeClock(NOW);
  const mocks = await startMocks({ modules: growth ? [dentrixModule, adsModule, reviewsModule, socialModule, visibilityModule] : [dentrixModule] });
  // DEMO_HISTORY is on in the rig: the test app's `off` is what a run by hand has to be told otherwise (history refuses `disabled`)
  const env = testEnv({
    SEED_CONNECTORS: 'mocks',
    MOCKS_URL: mocks.url,
    MOCK_DENTRIX_TOKEN: mocks.token('dentrix'),
    DEMO_HISTORY: 'on',
    ...(growth
      ? {
          MOCK_ADS_TOKEN: mocks.token('ads'),
          MOCK_ADS_WEBHOOK_SECRET: mocks.ctx.secret('MOCK_ADS_WEBHOOK_SECRET'),
          MOCK_REVIEWS_TOKEN: mocks.token('reviews'),
          MOCK_REVIEWS_WEBHOOK_SECRET: mocks.ctx.secret('MOCK_REVIEWS_WEBHOOK_SECRET'),
          MOCK_SOCIAL_TOKEN: mocks.token('social'),
          MOCK_SOCIAL_WEBHOOK_SECRET: mocks.ctx.secret('MOCK_SOCIAL_WEBHOOK_SECRET'),
          MOCK_VISIBILITY_TOKEN: mocks.token('visibility'),
        }
      : {}),
  });
  const { deps, tmp: template } = makeDeps({ env });
  seedConnectorsFromEnv(template.db, env, parseSettingsKey(env.SETTINGS_KEY));
  if (!(await runFullSync(deps)).ok) throw new Error('the rig could not sync the mirror');
  seedAtlanticSetup(template.db);
  for (const team of listTeams(template.db)) {
    const staff = [seedAgent(template.db, { first_name: 'Quill', last_name: 'Invented' }).id, seedAgent(template.db, { first_name: 'Wren', last_name: 'Invented' }).id];
    setTeamMembers(template.db, team.id, staff.map((staff_id, i) => ({ staff_id, is_lead: i === 0 })));
  }
  seedWorkflows(template.db, 'atlantic');
  if (growth) {
    // What boot does before the history starts: the site and its forms, the first review sync, the first account sync
    seedSite(template.db);
    seedForms(template.db);
    const signal = new AbortController().signal;
    await syncReviews(deps, signal);
    await syncAccounts(deps, signal);
  }
  await deps.connectors.close();

  return {
    mocks,
    env,
    fresh(opts = {}) {
      const over = testEnv({ ...env, ...opts.env });
      const copy: TmpDb = tmpDbFrom(template);
      const made = makeDeps({ env: over, ...(opts.log ? { log: opts.log.log } : {}) }, copy);
      repointMockConnectors(copy.db, over);
      return {
        deps: made.deps,
        async cleanup() {
          await made.deps.connectors.close();
          copy.cleanup();
        },
      };
    },
    async close() {
      await mocks.close();
      template.cleanup();
      restoreClock();
    },
  };
}

/** A database with the connectors seeded and nothing synced: the mirror is empty. */
export function unsyncedDeps(rig: HistoryRig): { deps: TestDeps; cleanup(): Promise<void> } {
  const tmp = tmpDb();
  const { deps } = makeDeps({ env: rig.env }, tmp);
  seedConnectorsFromEnv(tmp.db, rig.env, parseSettingsKey(rig.env.SETTINGS_KEY));
  return {
    deps,
    async cleanup() {
      await deps.connectors.close();
      tmp.cleanup();
    },
  };
}

/** A database with no connector at all. */
export function bareDeps(rig: HistoryRig): { deps: TestDeps; cleanup(): Promise<void> } {
  const tmp = tmpDb();
  const { deps } = makeDeps({ env: rig.env }, tmp);
  return {
    deps,
    async cleanup() {
      await deps.connectors.close();
      tmp.cleanup();
    },
  };
}

// ───────────── what a run leaves behind ─────────────

/** The tables history writes, in the order a comparison reads them. */
export const WRITTEN_TABLES = [
  'conversations',
  'conversation_messages',
  'conversation_events',
  'conversation_labels',
  'assistant_turns',
  'calls',
  'workflow_runs',
  'workflow_run_steps',
  'waitlist_fills',
  'waitlist_offers',
  'callbacks',
  'site_daily',
  'attributions',
  'booking_holds',
  'web_requests',
  'form_submissions',
  'ad_leads',
  'content_items',
  'social_posts',
  'content_automation_runs',
  'social_threads',
  'survey_requests',
] as const;

/** Each written table's row count and a hash of every row, ids included, in rowid order. */
export function snapshot(db: Db): Record<string, { n: number; sha: string }> {
  const out: Record<string, { n: number; sha: string }> = {};
  for (const t of WRITTEN_TABLES) {
    const rows = db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all();
    out[t] = { n: rows.length, sha: createHash('sha256').update(JSON.stringify(rows)).digest('hex') };
  }
  return out;
}

/** Every table's row count, for "this run touched only these tables". */
export function rowCounts(db: Db): Record<string, number> {
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").pluck().all() as string[];
  return Object.fromEntries(names.map((n) => [n, db.prepare(`SELECT COUNT(*) FROM ${n}`).pluck().get() as number]));
}

// ───────────── the plan, read back ─────────────

export interface Planned {
  ctx: HistoryContext;
  /** every day's actions, oldest first (a whole episode falls on one practice day) */
  actions: HistoryAction[];
  /** episode id to the `channel:address` of the thread it opened or found */
  threadOf: Map<string, string>;
}

/** The plan a run of `days` days writes, read from the same mirror: by the plan's own actions, never from the rows. */
export async function plannedHistory(deps: TestDeps, days: number, seed = SEED): Promise<Planned> {
  const ctx = await buildHistoryContext(deps, { seed, anchor: ANCHOR, days });
  const actions: HistoryAction[] = [];
  for (let d: LocalDate = ctx.from; d <= ctx.to; d = addDays(d, 1)) actions.push(...planDay(ctx, d));
  const threadOf = new Map<string, string>();
  for (const a of actions) if ((a.kind === 'open' || a.kind === 'inbound') && !threadOf.has(a.episode)) threadOf.set(a.episode, `${a.channel}:${a.address}`);
  return { ctx, actions, threadOf };
}
