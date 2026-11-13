// The content calendar and the content automations (FD-76, spec §6.9 Content > Calendar and Automations). The calendar is
// a Monday-to-Sunday week of scheduled and published items; the automations only ever make drafts, which FD-75's submit
// puts in review. Kept apart from contracts/content.ts, which FD-77 owns while it runs.

import type { LocalDate } from '../lib/time.js';
import type { ContentChannel, ContentType } from './content.js';
import type { IsoTime } from './common.js';

export interface CalendarEntry {
  id: number;
  type: ContentType;
  title: string;
  channels: ContentChannel[];
  status: 'scheduled' | 'published';
  /** `scheduled_for` of a scheduled item, `published_at` of a published one */
  at: IsoTime;
}

export interface CalendarDay {
  date: LocalDate;
  /** the practice is closed all day: a holiday, or a weekday without hours */
  closed: boolean;
  entries: CalendarEntry[];
}

/** The codes `last_error` takes. The web words each one. */
export const AUTOMATION_ERRORS = ['no_model', 'no_connector', 'content_unsafe', 'timeout', 'failed'] as const;
export type AutomationError = (typeof AUTOMATION_ERRORS)[number];

export interface AutomationView {
  key: string;
  label: string;
  trigger: string;
  enabled: boolean;
  on_since: IsoTime | null;
  last_run_at: IsoTime | null;
  made_total: number;
  /** the drafts made in the last 30 days, from the claims */
  made_30d: number;
  last_error: AutomationError | null;
}

/** The codes the automation routes answer with, besides `invalid_request`, `not_found`, `unauthorized` and `forbidden`. */
export type AutomationErrorCode = 'automation_off' | 'rate_limited';

export interface ContentCalendarApi {
  /** `week`: any date; a date that is not a Monday reads as the Monday of its own week. A malformed one is 400. */
  'GET /api/content/calendar': {
    query: { week?: string };
    res: { week: LocalDate; today: LocalDate; days: CalendarDay[]; ready_to_schedule: number };
  };
  'GET /api/content/automations': { res: { automations: AutomationView[] } };
  'PUT /api/content/automations/:key': { params: { key: string }; body: { enabled: boolean }; res: { automation: AutomationView } };
  'POST /api/content/automations/:key/run': { params: { key: string }; res: { automation: AutomationView; made: number } };
}

export const CONTENT_CALENDAR_ROUTES = [
  'GET /api/content/calendar',
  'GET /api/content/automations',
  'PUT /api/content/automations/:key',
  'POST /api/content/automations/:key/run',
] as const satisfies readonly (keyof ContentCalendarApi)[];
