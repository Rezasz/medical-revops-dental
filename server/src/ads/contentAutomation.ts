// "Repurpose top ads" (FD-73, FD-76's sixth automation; spec §6.9): each week, the campaign that brought the most booked
// patients over the last 30 days becomes one social post on Instagram and Facebook, once per campaign, waiting for
// approval like any other draft. Ties go to the lower cost per booked patient. A campaign with no booked patient never
// counts. The week comes due at the first tick at or after Monday 08:00 (practice time); Run now ignores the time of day.
//
// Booked patients are read from our own tables by our own campaign codes (attribution.ts); the platform answers only its
// campaigns and spend, and nothing about a patient goes to it or to the model. The model reads the campaign's name and
// type as data (wrapData), and its draft passes FD-75's content check or nothing is made. Without a model nothing is made
// and nothing is claimed (last_error no_model), so a key added later that week still makes the post. Logs carry campaign
// ids and codes only.

import { wrapData } from '../assistant/wrap.js';
import type { ContentAutomation } from '../content/automations.js';
import { weekOf } from '../content/calendar.js';
import { checkedText, ContentError, hitsFor } from '../content/core.js';
import { draftWithModel, type ModelDraft } from '../content/generate.js';
import { createItem } from '../content/store.js';
import { PRACTICE_TIME_ZONE, type ContentChannel } from '../contracts.js';
import type { AppDeps } from '../deps.js';
import type { Actor } from '../exceptions/types.js';
import type { AdCampaign, AdType } from '../integrations/contracts/ads.js';
import { addDays, localParts, zonedInstant } from '../lib/time.js';
import { llmKeySet } from '../llm/index.js';
import { bookedByCampaign } from './attribution.js';
import { within } from './overview.js';

const SYSTEM: Actor = { kind: 'system' };
const WINDOW_DAYS = 30;
const DAY_MS = 86_400_000;
const CHANNELS: ContentChannel[] = ['instagram', 'facebook'];
const BRIEF =
  "A short, upbeat social post for the practice's followers, in the spirit of one of its ad campaigns, named below. Speak to everyone, never to one person: no price, no offer and no promise.";
const TYPE_LABELS: Record<AdType, string> = {
  search: 'Search',
  performance_max: 'Performance Max',
  local_services: 'Local Services',
  lead_form: 'Lead form',
  video: 'Video',
  social: 'Social',
};
const errClass = (err: unknown): string => (err instanceof Error ? err.name : 'unknown');

type Top = { ok: true; campaign: AdCampaign | null } | { ok: false; code: string };

/**
 * The campaign with the most booked patients in [now − 30 days, now), ties to the lower spend per booked patient over
 * the same 30 practice days, then the lower id; null when none has a booked patient. Spend is asked for only on a tie.
 */
async function topCampaign(deps: AppDeps, now: Date, signal: AbortSignal): Promise<Top> {
  const client = deps.connectors.forRole('ads');
  if (!client) return { ok: false, code: 'no_connector' };
  const list = await within(client.call('list_campaigns', {}, signal), signal);
  if (!list.ok) return { ok: false, code: list.code };
  const counts = bookedByCampaign(deps.db, list.value.campaigns, new Date(now.getTime() - WINDOW_DAYS * DAY_MS), now);
  const booked = (c: AdCampaign): number => counts.get(c.id)?.booked ?? 0;
  const most = Math.max(0, ...list.value.campaigns.map(booked));
  if (most === 0) return { ok: true, campaign: null };
  const leaders = list.value.campaigns.filter((c) => booked(c) === most).sort((a, b) => (a.id < b.id ? -1 : 1));
  if (leaders.length === 1) return { ok: true, campaign: leaders[0]! };
  const today = localParts(now, PRACTICE_TIME_ZONE).date;
  const stats = await within(client.call('campaign_stats', { from: addDays(today, -(WINDOW_DAYS - 1)), to: today }, signal), signal);
  if (!stats.ok) return { ok: false, code: stats.code };
  const spend = new Map<string, number>();
  for (const r of stats.value.rows) spend.set(r.campaign_id, (spend.get(r.campaign_id) ?? 0) + r.spend_cents);
  const perBooked = (c: AdCampaign): number => Math.round((spend.get(c.id) ?? 0) / most);
  return { ok: true, campaign: [...leaders].sort((a, b) => perBooked(a) - perBooked(b))[0]! };
}

export const topAdsAutomation: ContentAutomation = {
  key: 'top_ads',
  label: 'Repurpose top ads',
  trigger: 'Every Monday → turn your best ad into a post',
  order: 60,
  async run(deps, ctx, signal) {
    const { db, log } = deps;
    const monday = weekOf(localParts(ctx.now, PRACTICE_TIME_ZONE).date);
    const due = zonedInstant(monday, '08:00', PRACTICE_TIME_ZONE).getTime();
    // A week that began before the automation was switched on is older than on_since: never back-filled.
    if (Date.parse(ctx.on_since) > due) return ctx.made();
    if (!ctx.manual && ctx.now.getTime() < due) return ctx.made();
    // The week is looked at once: whatever it finds, it is claimed (with nothing made) unless it could not look.
    const week = `week:${monday}`;
    if (ctx.claimed(week)) return ctx.made();
    if (!llmKeySet(deps)) {
      ctx.note('no_model');
      return ctx.made();
    }
    const top = await topCampaign(deps, ctx.now, signal);
    if (signal.aborted) return ctx.made();
    if (!top.ok) {
      // The platform did not answer: the next tick looks again.
      log.warn({ automation: 'top_ads', code: top.code }, 'content automation source unavailable');
      ctx.note(top.code === 'no_connector' ? 'no_connector' : 'failed');
      return ctx.made();
    }
    const campaign = top.campaign;
    if (campaign === null || ctx.claimed(`ad:${campaign.id}`)) {
      ctx.claim(week, () => null);
      return ctx.made();
    }
    let draft: ModelDraft | null = null;
    try {
      const block = wrapData('ad_campaign', `Name: ${campaign.name}\nType: ${TYPE_LABELS[campaign.type]}`);
      [draft = null] = (await draftWithModel(deps, { brief: `${BRIEF}\n\n${block}`, channels: CHANNELS }, signal)) ?? [];
    } catch (err) {
      if (signal.aborted) return ctx.made();
      log.warn({ automation: 'top_ads', campaign: campaign.id, err_class: errClass(err), code: err instanceof ContentError ? err.code : null }, 'content automation model unavailable');
    }
    // One model call a week at most: a refused, failed or unclean draft waits for next Monday.
    if (draft === null || hitsFor(db, checkedText(draft), null).length > 0) {
      ctx.note(draft === null ? 'failed' : 'content_unsafe');
      ctx.claim(week, () => null);
      return ctx.made();
    }
    const written = draft;
    const item = ctx.claim(`ad:${campaign.id}`, () =>
      createItem(
        db,
        { type: 'social_post', title: written.title, body: written.body, visual: written.visual, channels: CHANNELS, tags: [], featured_patient_id: null, source: 'top_ad', source_ref: campaign.id, ai: true },
        SYSTEM,
      ),
    );
    ctx.claim(week, () => null);
    if (item) await ctx.submit(item);
    return ctx.made();
  },
};
