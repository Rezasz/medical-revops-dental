// The Paid ads overview (FD-73, spec §6.9): the practice month's campaigns and spend from the `ads` connector, beside
// our own leads, booked patients and speed-to-lead. The platform's answer has a 5-second budget tied to the request and
// is kept 60 seconds of real time per month and platform filter; a write clears it. Without an answer the campaigns
// last read are shown with spend 0 and the error named; without a connector, none are. Our own counts always come
// from our own tables, matched by our own codes (attribution.ts), and campaigns we know only from their leads still
// count in the tiles.

import { AD_PLATFORMS, type AdCampaign, type AdPlatform, type AdStatsRow } from '../integrations/contracts/ads.js';
import type { ConnectorErrorCode, ConnectorResult, RoleClient } from '../connectors/client.js';
import { PRACTICE_TIME_ZONE, type AdCampaignRow, type AdsOverview } from '../contracts.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { realNowMs } from '../lib/clock.js';
import { addDays, localParts, zonedInstant } from '../lib/time.js';
import { bookedByCampaign, campaignCode, type CampaignCounts } from './attribution.js';

export const OVERVIEW_TIMEOUT_MS = 5_000;
export const OVERVIEW_CACHE_MS = 60_000;
/** The overview reads this month and this many before it. */
const MONTHS_BACK = 2;
/** The speed-to-lead bound: a text later than this is over a minute. */
const SPEED_BOUND_S = 60;
const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

// ───────────── months ─────────────

export function practiceMonth(now: Date): string {
  return localParts(now, PRACTICE_TIME_ZONE).date.slice(0, 7);
}

function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return d.toISOString().slice(0, 7);
}

/** This practice month and the two before it, newest first. */
export function allowedMonths(now: Date): string[] {
  const current = practiceMonth(now);
  return Array.from({ length: MONTHS_BACK + 1 }, (_, i) => shiftMonth(current, -i));
}

export function isAllowedMonth(month: string, now: Date): boolean {
  return MONTH.test(month) && allowedMonths(now).includes(month);
}

/** The month's instants [from, to) in practice time, and its stats days up to today. */
export function monthWindow(month: string, now: Date): { from: Date; to: Date; firstDay: string; lastDay: string } {
  const firstDay = `${month}-01`;
  const next = `${shiftMonth(month, 1)}-01`;
  const today = localParts(now, PRACTICE_TIME_ZONE).date;
  const end = addDays(next, -1);
  return { from: zonedInstant(firstDay, '00:00', PRACTICE_TIME_ZONE), to: zonedInstant(next, '00:00', PRACTICE_TIME_ZONE), firstDay, lastDay: end < today ? end : today };
}

// ───────────── the platform's answer ─────────────

interface Fetched {
  at: number;
  campaigns: AdCampaign[];
  stats: AdStatsRow[];
}

const cache = new WeakMap<Db, Map<string, Fetched>>();
/** The campaigns last read, per database: what an error still shows. A restart forgets them. */
const lastCampaigns = new WeakMap<Db, AdCampaign[]>();

/** After a create or a switch: the next read asks the platform. */
export function clearAdsCache(db: Db): void {
  cache.delete(db);
}

/** The month's spend per campaign from the cache, when it holds the month: a write's answer row. */
export function cachedSpend(db: Db, month: string, campaignId: string): number {
  const hit = cache.get(db)?.get(`${month}|all`);
  return hit ? hit.stats.filter((s) => s.campaign_id === campaignId).reduce((sum, s) => sum + s.spend_cents, 0) : 0;
}

/**
 * A call that stops waiting at the abort and answers `timeout` (FD-12's shared connect takes no caller's signal; the
 * dropped call ends on its own within FD-12's limits, as Today's open-time read does).
 */
export function within<T>(call: Promise<ConnectorResult<T>>, signal: AbortSignal): Promise<ConnectorResult<T>> {
  const settled = call.catch((): ConnectorResult<T> => ({ ok: false, code: 'unavailable' }));
  const aborted = new Promise<ConnectorResult<T>>((resolve) => {
    const answer = (): void => resolve({ ok: false, code: 'timeout' });
    if (signal.aborted) return answer();
    signal.addEventListener('abort', answer, { once: true });
    void settled.then(() => signal.removeEventListener('abort', answer));
  });
  return Promise.race([settled, aborted]);
}

async function fetchMonth(
  db: Db,
  client: RoleClient<'ads'>,
  key: string,
  days: { firstDay: string; lastDay: string },
  signal: AbortSignal,
): Promise<{ ok: true; value: Fetched } | { ok: false; code: ConnectorErrorCode }> {
  const hit = cache.get(db)?.get(key);
  if (hit && realNowMs() - hit.at < OVERVIEW_CACHE_MS) return { ok: true, value: hit };
  const [list, stats] = await Promise.all([
    within(client.call('list_campaigns', {}, signal), signal),
    days.firstDay <= days.lastDay ? within(client.call('campaign_stats', { from: days.firstDay, to: days.lastDay }, signal), signal) : Promise.resolve({ ok: true as const, value: { rows: [] } }),
  ]);
  if (!list.ok) return list;
  if (!stats.ok) return stats;
  const value: Fetched = { at: realNowMs(), campaigns: list.value.campaigns, stats: stats.value.rows };
  let byKey = cache.get(db);
  if (!byKey) cache.set(db, (byKey = new Map()));
  byKey.set(key, value);
  lastCampaigns.set(db, value.campaigns);
  return { ok: true, value };
}

// ───────────── our own counts ─────────────

/** A campaign's row: the platform's fields, our code, the month's spend, and our own counts. */
export function campaignRow(c: AdCampaign, spend: number, counts: CampaignCounts | undefined, spendKnown: boolean): AdCampaignRow {
  const booked = counts?.booked ?? 0;
  return {
    ...c,
    code: campaignCode(c.final_url),
    spend_cents: spend,
    leads: counts?.leads ?? 0,
    booked,
    cost_per_booked_cents: spendKnown && booked > 0 ? Math.round(spend / booked) : null,
  };
}

/** Nearest-rank percentile of sorted values. */
function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))]!;
}

function speedOf(db: Db, from: Date, to: Date, platform: AdPlatform | undefined): AdsOverview['speed'] {
  const rows = db
    .prepare(
      `SELECT received_at, texted_at FROM ad_leads
        WHERE julianday(received_at) >= julianday(?) AND julianday(received_at) < julianday(?) AND (? IS NULL OR platform = ?)`,
    )
    .all(from.toISOString(), to.toISOString(), platform ?? null, platform ?? null) as { received_at: string; texted_at: string | null }[];
  const secs = rows
    .filter((r) => r.texted_at !== null)
    .map((r) => Math.max(0, Math.round((Date.parse(r.texted_at as string) - Date.parse(r.received_at)) / 1000)))
    .sort((a, b) => a - b);
  return { leads: rows.length, median_s: percentile(secs, 0.5), p90_s: percentile(secs, 0.9), over_60: secs.filter((s) => s > SPEED_BOUND_S).length };
}

/**
 * The overview for a practice month and an optional platform. `signal` is the request's: a caller that goes away
 * ends the wait.
 */
export async function adsOverview(deps: AppDeps, q: { month: string; platform?: AdPlatform }, now: Date, signal: AbortSignal): Promise<AdsOverview> {
  const { db } = deps;
  const win = monthWindow(q.month, now);
  const client = deps.connectors.forRole('ads');
  let error: ConnectorErrorCode | null = null;
  let campaigns: AdCampaign[] = [];
  let stats: AdStatsRow[] = [];
  if (client) {
    const got = await fetchMonth(db, client, `${q.month}|${q.platform ?? 'all'}`, win, AbortSignal.any([signal, AbortSignal.timeout(OVERVIEW_TIMEOUT_MS)]));
    if (got.ok) {
      campaigns = got.value.campaigns;
      stats = got.value.stats;
    } else {
      error = got.code;
      campaigns = lastCampaigns.get(db) ?? [];
      deps.log.warn({ code: got.code }, 'ads overview: the platform did not answer');
    }
  }
  const spendKnown = client !== null && error === null;
  const known = new Set(campaigns.map((c) => c.id));
  // Campaigns we know only from their leads: no row, but their leads and booked patients count in the tiles.
  const fromLeads = (
    db
      .prepare(
        `SELECT DISTINCT campaign_id, platform FROM ad_leads
          WHERE julianday(received_at) >= julianday(?) AND julianday(received_at) < julianday(?) ORDER BY campaign_id`,
      )
      .all(win.from.toISOString(), win.to.toISOString()) as { campaign_id: string; platform: string }[]
  ).filter((l) => !known.has(l.campaign_id));
  const counts = bookedByCampaign(db, [...campaigns, ...fromLeads.map((l) => ({ id: l.campaign_id, final_url: '' }))], win.from, win.to);

  const inFilter = (platform: string): boolean => q.platform === undefined || platform === q.platform;
  const spendOf = new Map<string, number>();
  for (const s of stats) spendOf.set(s.campaign_id, (spendOf.get(s.campaign_id) ?? 0) + s.spend_cents);
  const rows = campaigns.filter((c) => inFilter(c.platform)).map((c) => campaignRow(c, spendKnown ? (spendOf.get(c.id) ?? 0) : 0, counts.get(c.id), spendKnown));

  const counted = [...rows.map((r) => r.id), ...fromLeads.filter((l) => inFilter(l.platform)).map((l) => l.campaign_id)];
  const appointments = counted.flatMap((id) => counts.get(id)?.appointment_ids ?? []);
  const booked =
    appointments.length === 0
      ? 0
      : (db.prepare(`SELECT COUNT(DISTINCT patient_id) FROM crm_appointments WHERE id IN (${appointments.map(() => '?').join(', ')})`).pluck().get(...appointments) as number);
  const spend = rows.reduce((sum, r) => sum + r.spend_cents, 0);
  return {
    connected: client !== null,
    error,
    month: q.month,
    tiles: {
      cost_per_booked_cents: spendKnown && booked > 0 ? Math.round(spend / booked) : null,
      spend_cents: spend,
      leads: counted.reduce((sum, id) => sum + (counts.get(id)?.leads ?? 0), 0),
      booked,
    },
    platforms: AD_PLATFORMS.map((platform) => ({ platform, campaigns: campaigns.filter((c) => c.platform === platform).length })).filter((p) => p.campaigns > 0),
    campaigns: rows,
    speed: speedOf(db, win.from, win.to, q.platform),
  };
}
