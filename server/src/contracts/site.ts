// The practice website we host (FD-67, spec §6.9 "Website", §6.3 "Website chat"): seven pages built from typed
// sections, rendered on the server on a host of their own (SITE_HOST), with our own cookieless counts and the chat
// bubble as the `webchat` channel. The staff side reads the pages, the stats and a preview; the public side posts view
// beacons and chats. Every field of a section is plain text: the schema refuses < and > (site/sections.ts).

import type { LocalDate } from '../lib/time.js';
import type { IsoTime } from './common.js';

export const SECTION_KINDS = ['hero', 'services', 'insurance', 'reviews_quote', 'booking_band', 'faq', 'team', 'contact', 'form'] as const;
export type SectionKind = (typeof SECTION_KINDS)[number];
export type SiteArt = 'smile' | 'chair' | 'sunrise' | 'tooth';
export type ButtonAction = 'book' | 'chat' | 'call';

export type SiteSection = { id: string /* s1… */ } & (
  | { kind: 'hero'; headline: string /* ≤80 */; text: string /* ≤240 */; button_label: string /* ≤24 */; button_action: ButtonAction; art: SiteArt }
  | { kind: 'services'; title: string /* ≤60 */; items: { name: string /* ≤40 */; text: string /* ≤140 */ }[] /* 1–8 */ }
  | { kind: 'insurance'; title: string; text: string /* ≤240 */; carriers: string[] /* ≤20, each ≤40 */; ask_in_chat: boolean }
  | { kind: 'reviews_quote'; quote: string /* ≤280 */; attribution: string /* ≤60 */; rating_line: string /* ≤60 */ }
  | { kind: 'booking_band'; title: string; text: string /* ≤160 */; button_label: string }
  | { kind: 'faq'; title: string; items: { q: string /* ≤120 */; a: string /* ≤600 */ }[] /* 1–12 */ }
  | { kind: 'team'; title: string; members: { name: string /* ≤60 */; role: string /* ≤60 */; bio: string /* ≤240 */ }[] /* 1–12 */ }
  | { kind: 'contact'; title: string; text: string /* ≤240 */; show_hours: boolean; show_directions: boolean }
  | { kind: 'form'; form_key: string /* FD-69's form key */; title: string; text: string; button_label: string }
);

export interface PageSeo {
  title: string /* ≤60 */;
  description: string /* ≤155 */;
}

export interface PageContent {
  sections: SiteSection[] /* 1–12 */;
  seo: PageSeo;
}

export interface SiteTheme {
  primary: string /* #rrggbb */;
  accent: string;
  font: 'sans' | 'serif' | 'rounded';
  mark: 'tooth' | 'smile' | 'leaf' | 'none';
}

export interface SitePageSummary {
  id: number;
  key: string;
  path: string;
  nav_label: string;
  in_nav: boolean;
  state: 'published' | 'draft_changes' | 'unpublished';
  published_at: IsoTime | null;
  /** the publishing staff member's display name; null for the seed (the system) */
  published_by: string | null;
  views_30d: number;
  visitors_30d: number;
  conversions_30d: number;
  conversion_rate: number | null;
}

export interface SiteStats {
  days: 30;
  visitors: number;
  views: number;
  bookings: number;
  forms: number;
  chats: number;
  visitor_to_booking: number | null;
  trend: { day: LocalDate; visitors: number; bookings: number }[];
}

export type AttributionSource = 'chat' | 'booking' | 'form' | 'ad_lead';

export interface Attribution {
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  click_id?: string;
}

export interface ChatConfig {
  greeting: string;
  after_hours: string | null;
  practice: string;
  phone: string;
  /** FD-69 fills it */
  trigger: { id: number; message: string; delay_s: number } | null;
  fictional: boolean;
}

export interface ChatMessageView {
  id: number;
  from: 'visitor' | 'assistant' | 'team';
  text: string;
  at: IsoTime;
}

export interface SiteApi {
  'GET /api/site/pages': { res: { pages: SitePageSummary[]; site_url: string; theme: SiteTheme } };
  'GET /api/site/stats': { res: SiteStats };
  'GET /api/site/pages/:id/preview': { params: { id: string }; query: { state?: 'draft' | 'published' }; res: string /* text/html */ };
  'POST /api/public/site/view': { body: { page: string /* page key or 'embed' */; utm?: Attribution }; res: { ok: true } };
  'GET /api/public/chat/config': { query: { page: string }; res: ChatConfig };
  'POST /api/public/chat/messages': {
    body: { token?: string; client_id: string /* uuid */; text: string /* 1–1000 */; page: string; trigger_id?: number; utm?: Attribution };
    res: { token: string; messages: ChatMessageView[] };
  };
  /** the token in the x-chat-token header, never in the URL */
  'GET /api/public/chat/messages': { query: { after?: string }; res: { messages: ChatMessageView[]; typing: boolean } };
}

export const SITE_ROUTES = [
  'GET /api/site/pages',
  'GET /api/site/stats',
  'GET /api/site/pages/:id/preview',
  'POST /api/public/site/view',
  'GET /api/public/chat/config',
  'POST /api/public/chat/messages',
  'GET /api/public/chat/messages',
] as const satisfies readonly (keyof SiteApi)[];
