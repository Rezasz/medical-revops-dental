// Paid ads (FD-73, spec §6.9 "Campaigns · Paid ads"): the month's campaigns from the ads connector beside our own counts.
// Leads and booked patients come from our own tables (FD-67's attributions, FD-69's holds, the conversations' booked
// visits and FD-18's mirror), matched by our own campaign codes; nothing about a patient goes to a platform. The read:
// any signed-in user. Create and switch: admins. Error bodies carry codes only.

import type { ConnectorErrorCode } from '../connectors/client.js';
import type { AdCampaign, AdPlatform, AdType } from '../integrations/contracts/ads.js';

export type { AdCampaign, AdPlatform, AdType };

export interface AdCampaignRow extends AdCampaign {
  /** the `utm_campaign` in final_url (our own code), or null */
  code: string | null;
  /** the month's spend; 0 when the connector did not answer */
  spend_cents: number;
  /** distinct conversations attributed to the campaign in the month */
  leads: number;
  /** distinct mirror patients whose booked visit counts for the campaign in the month */
  booked: number;
  /** spend / booked, rounded; null at 0 booked */
  cost_per_booked_cents: number | null;
}

export interface AdsOverview {
  /** an enabled `ads` connector */
  connected: boolean;
  /** the connector's error code when it did not answer; our own counts are still shown, with spend 0 */
  error: ConnectorErrorCode | null;
  /** YYYY-MM, practice time */
  month: string;
  tiles: { cost_per_booked_cents: number | null; spend_cents: number; leads: number; booked: number };
  /** every campaign's platform with its count, whatever the platform filter */
  platforms: { platform: AdPlatform; campaigns: number }[];
  campaigns: AdCampaignRow[];
  /** the month's ad leads: texted_at − received_at, in seconds */
  speed: { leads: number; median_s: number | null; p90_s: number | null; over_60: number };
}

export interface AdsApi {
  /** 400 invalid_request: a month outside this one and the two before, or an unknown platform */
  'GET /api/ads/overview': { query: { month?: string; platform?: AdPlatform }; res: AdsOverview };
  /**
   * 400 invalid_request (field paths), 400 not_published (the landing path is no published page), 409 no_connector,
   * 409 conflict (the platform refused: the account is full), 502 provider_error { code }
   */
  'POST /api/ads/campaigns': {
    body: { platform: AdPlatform; type: AdType; name: string; daily_budget_cents: number; landing_path: string };
    res: { campaign: AdCampaignRow };
  };
  /** 400 invalid_request, 404 not_found, 409 no_connector, 502 provider_error { code } */
  'POST /api/ads/campaigns/:id/status': { params: { id: string }; body: { status: 'on' | 'off' }; res: { campaign: AdCampaignRow } };
}

export const ADS_ROUTES = [
  'GET /api/ads/overview',
  'POST /api/ads/campaigns',
  'POST /api/ads/campaigns/:id/status',
] as const satisfies readonly (keyof AdsApi)[];
