// The Website page's editor (FD-68, spec §6.9): a page's draft and its published version, versions, new pages, the
// site's look and the AI rewrite of one field. Every write is admin-only; the two GETs are any signed-in user's.
// Errors are { error: <code> } and name no text; the rewrite's refusals also carry the outbound keys that tripped.

import type { OutboundKey } from '../assistant/guardrails/detect.js';
import type { IsoTime } from './common.js';
import type { PageContent, SitePageSummary, SiteTheme } from './site.js';

/** One text field whose words trip FD-27's outbound detectors; `field` is a path such as 'headline' or 'items.2.text'. */
export interface FieldIssue {
  section_id: string | 'seo';
  field: string;
  key: OutboundKey;
}

export const REWRITE_STYLES = ['clearer', 'warmer', 'shorter', 'spanish'] as const;
export type RewriteStyle = (typeof REWRITE_STYLES)[number];

export interface PageDetail {
  page: SitePageSummary;
  draft: PageContent;
  draft_version: number;
  published: PageContent | null;
  published_version: number | null;
  issues: FieldIssue[];
}

/** A rewrite the guardrails refused (HTTP 422): the field stays as it was. `keys` is empty for markup or length. */
export interface RewriteRefusal {
  error: 'guardrail' | 'too_long';
  keys: OutboundKey[];
}

export interface SiteEditorApi {
  'GET /api/site/pages/:id': { params: { id: string }; res: PageDetail };
  'PUT /api/site/pages/:id/draft': {
    params: { id: string };
    body: { content: PageContent; nav_label: string; in_nav: boolean; draft_version: number };
    res: { draft_version: number; issues: FieldIssue[] };
  };
  'POST /api/site/pages/:id/publish': { params: { id: string }; body: { draft_version: number }; res: PageDetail };
  'POST /api/site/pages/:id/discard': { params: { id: string }; res: PageDetail };
  'GET /api/site/pages/:id/versions': {
    params: { id: string };
    res: { versions: { version: number; published_at: IsoTime; published_by: string | null }[] };
  };
  'POST /api/site/pages/:id/versions/:version/restore': { params: { id: string; version: string }; res: PageDetail };
  'POST /api/site/pages': { body: { nav_label: string; key: string; copy_of?: number }; res: PageDetail };
  'DELETE /api/site/pages/:id': { params: { id: string }; res: { ok: true } };
  'POST /api/site/rewrite': {
    body: { page_id: number; section_id: string; field: string; text: string; style: RewriteStyle };
    res: { text: string };
  };
  'PUT /api/site/theme': { body: SiteTheme; res: { theme: SiteTheme } };
}

export const SITE_EDITOR_ROUTES = [
  'GET /api/site/pages/:id',
  'PUT /api/site/pages/:id/draft',
  'POST /api/site/pages/:id/publish',
  'POST /api/site/pages/:id/discard',
  'GET /api/site/pages/:id/versions',
  'POST /api/site/pages/:id/versions/:version/restore',
  'POST /api/site/pages',
  'DELETE /api/site/pages/:id',
  'POST /api/site/rewrite',
  'PUT /api/site/theme',
] as const satisfies readonly (keyof SiteEditorApi)[];
