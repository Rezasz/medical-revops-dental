import type { SiteApi } from '@contracts';
import { api, ApiError } from '../../lib/api';

// The Website page's server calls (plan FD-67): Part 1's staff API. `WebsiteClient` is the one place a test stands in for
// the server: the page takes it as a parameter and defaults to the real calls. The preview is not fetched here: the
// frame loads it by URL (model.ts previewFrame).

export type SitePages = SiteApi['GET /api/site/pages']['res'];
export type SiteStatsAnswer = SiteApi['GET /api/site/stats']['res'];

export interface WebsiteClient {
  /** the pages with their 30-day numbers, the live site's URL and its theme */
  pages(): Promise<SitePages>;
  /** the site's 30-day totals and its daily trend */
  stats(): Promise<SiteStatsAnswer>;
}

export const websiteClient: WebsiteClient = {
  pages: () => api('GET /api/site/pages'),
  stats: () => api('GET /api/site/stats'),
};

/** A refused request's code (the server's), or `network`: all the console may carry. */
export const failureCode = (err: unknown): string => (err instanceof ApiError ? err.code : 'network');
