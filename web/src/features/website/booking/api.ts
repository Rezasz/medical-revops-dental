import type { ApiRoute, BookingApi, SchedulingRules, SiteForm, SubmissionView } from '@contracts';
import { api, ApiError } from '../../../lib/api';
import type { FormBody } from './model';

// The Booking & forms tab's server calls (plan FD-69; Part 2's staff API, and FD-28's rules route for the type toggle).
// Every call goes through `logged`: a failure leaves its route and status in the console, and nothing it sent or got.

export type BookingSettings = BookingApi['GET /api/booking/settings']['res'];
export interface TeamOption {
  key: string;
  name: string;
}

/** Leaves "booking request failed <route> <status>" in the console and rethrows; a request that never answered is `network`. */
function logged<T>(route: ApiRoute, call: Promise<T>): Promise<T> {
  return call.catch((err: unknown) => {
    console.warn('booking request failed', route, err instanceof ApiError ? err.status : 'network');
    throw err;
  });
}

export interface BookingClient {
  settings(): Promise<BookingSettings>;
  forms(): Promise<SiteForm[]>;
  submissions(): Promise<SubmissionView[]>;
  teams(): Promise<TeamOption[]>;
  /** FD-28's rules, read whole so a toggle puts them back whole (admins only) */
  rules(): Promise<SchedulingRules>;
  saveRules(rules: SchedulingRules): Promise<SchedulingRules>;
  saveOrigins(origins: string[]): Promise<string[]>;
  createForm(body: FormBody & { key: string }): Promise<SiteForm>;
  updateForm(id: number, body: FormBody): Promise<SiteForm>;
  setFormEnabled(id: number, enabled: boolean): Promise<SiteForm>;
}

export const bookingClient: BookingClient = {
  settings: () => logged('GET /api/booking/settings', api('GET /api/booking/settings')),
  forms: async () => (await logged('GET /api/forms', api('GET /api/forms'))).forms,
  submissions: async () => (await logged('GET /api/forms/submissions', api('GET /api/forms/submissions'))).submissions,
  teams: async () => (await logged('GET /api/teams', api('GET /api/teams'))).teams.map((t) => ({ key: t.key, name: t.name })),
  rules: async () => (await logged('GET /api/scheduling/rules', api('GET /api/scheduling/rules'))).rules,
  saveRules: async (rules) => (await logged('PUT /api/scheduling/rules', api('PUT /api/scheduling/rules', { body: { rules } }))).rules,
  saveOrigins: async (origins) => (await logged('PUT /api/booking/embed-origins', api('PUT /api/booking/embed-origins', { body: { origins } }))).origins,
  createForm: async (body) => (await logged('POST /api/forms', api('POST /api/forms', { body }))).form,
  updateForm: async (id, { key: _key, ...body }) => (await logged('PUT /api/forms/:id', api('PUT /api/forms/:id', { params: { id: String(id) }, body }))).form,
  setFormEnabled: async (id, enabled) =>
    (await logged('POST /api/forms/:id/status', api('POST /api/forms/:id/status', { params: { id: String(id) }, body: { enabled } }))).form,
};
