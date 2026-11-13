import type { AutomationView, ContentCalendarApi } from '@contracts';
import { api } from '../../lib/api';

// The Calendar and Automations tabs' server calls (plan FD-76). `CalendarClient` is the one place a test stands in for
// the server: a component takes it and defaults to the real calls.

export type CalendarWeek = ContentCalendarApi['GET /api/content/calendar']['res'];

export interface CalendarClient {
  /** `week` is a date on the URL, or null for the practice's current week */
  calendar(week: string | null): Promise<CalendarWeek>;
  automations(): Promise<AutomationView[]>;
  /** admins only: the answer is the automation as it now is */
  switchTo(key: string, enabled: boolean): Promise<AutomationView>;
  /** admins only: once a minute per automation; `made` is the drafts this run made */
  runNow(key: string): Promise<{ automation: AutomationView; made: number }>;
}

export const calendarClient: CalendarClient = {
  calendar: (week) => api('GET /api/content/calendar', { query: week === null ? {} : { week } }),
  automations: async () => (await api('GET /api/content/automations')).automations,
  switchTo: async (key, enabled) => (await api('PUT /api/content/automations/:key', { params: { key }, body: { enabled } })).automation,
  runNow: (key) => api('POST /api/content/automations/:key/run', { params: { key } }),
};
