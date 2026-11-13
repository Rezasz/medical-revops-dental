// Search visibility (FD-74, spec §6.9 Campaigns › SEO·GEO·AEO·AIO): the four scores with their trends, the tracked patient
// questions, and FD-75's content queue for the search tags. Reads: any signed-in user. Refresh, add and remove: admins.

import type { VisibilityMetric } from '../integrations/contracts/visibility.js';
import type { LocalDate } from '../lib/time.js';
import type { IsoTime } from './common.js';
import type { ContentItem } from './content.js';

export type { VisibilityMetric };

export interface VisibilityScore {
  key: VisibilityMetric;
  label: string;
  /** null before the first sync, and for the average position when no question is ranked */
  value: number | null;
  unit: 'position' | 'percent' | 'count';
  better: 'lower' | 'higher';
  /** the change since four weeks before `as_of`; null when there is no point to compare */
  delta_4w: number | null;
  /** weekly points, oldest first, the last on `as_of` */
  trend: { date: LocalDate; value: number }[];
}

export interface TrackedQuestion {
  id: string;
  query: string;
  google_rank: number | null;
  ai_overview: boolean;
  chatgpt: boolean;
  perplexity: boolean;
  checked_on: LocalDate;
}

export interface VisibilityView {
  /** an enabled `visibility` connector */
  connector: boolean;
  as_of: LocalDate | null;
  synced_at: IsoTime | null;
  /** an error class, for admins; null for everyone else */
  error: string | null;
  scores: VisibilityScore[];
  questions: TrackedQuestion[];
  /** FD-75's items tagged seo, geo, aeo or aio: unpublished, or published in the last 30 days; at most 12 */
  queue: ContentItem[];
}

export interface VisibilityApi {
  'GET /api/visibility': { res: VisibilityView };
  /** 429 refresh_limit within 10 minutes of the last Refresh now; 409 no_connector */
  'POST /api/visibility/refresh': { res: VisibilityView };
  /** 400 invalid_request, 400 looks_personal, 409 exists, 409 questions_full, 409 no_connector, 502 provider_error */
  'POST /api/visibility/questions': { body: { query: string }; res: VisibilityView };
  /** 404 not_found, 409 no_connector, 502 provider_error */
  'DELETE /api/visibility/questions/:id': { params: { id: string }; res: VisibilityView };
}

export const VISIBILITY_ROUTES = [
  'GET /api/visibility',
  'POST /api/visibility/refresh',
  'POST /api/visibility/questions',
  'DELETE /api/visibility/questions/:id',
] as const satisfies readonly (keyof VisibilityApi)[];
