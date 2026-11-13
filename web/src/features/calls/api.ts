import type { CallDetail, CallListItem, CallsApi, PatientListItem, VoiceAgentSettings } from '@contracts';
import { api, ApiError } from '../../lib/api';

// The Calls page's server calls (plan FD-65): FD-64's four routes and the two Call back routes. `CallsClient` is the one
// place a test stands in for the server: a component takes it as a parameter and defaults to the real calls.

type Query = CallsApi['GET /api/calls']['query'];
type Listing = CallsApi['GET /api/calls']['res'];
type Settings = CallsApi['GET /api/voice/settings']['res'];
type Slots = CallsApi['GET /api/calls/callback-slots']['res'];
export type CallbackRequest = CallsApi['POST /api/calls/callback']['body'];
export type CallbackBooked = CallsApi['POST /api/calls/callback']['res']['callback'];
export type ManualCallRequest = CallsApi['POST /api/calls/manual']['body'];

/** As many patients as the dialog's search shows. */
const SEARCH_RESULTS = 8;

export interface CallsClient {
  /** a day's calls, a patient's, a filter's; `stats` is the day's. A patient's list writes one `patient.view`: call it once per opening. */
  list(query: Query): Promise<Listing>;
  /** one call with its transcript; the server audits it at most once per reader and call every 10 minutes */
  get(id: number): Promise<CallDetail>;
  settings(): Promise<Settings>;
  /** admin only */
  saveSettings(body: VoiceAgentSettings): Promise<Settings>;
  slots(teamKey: string): Promise<Slots>;
  callback(body: CallbackRequest): Promise<CallbackBooked>;
  /** staff only: a call written down by hand; a repeated `client_ref` answers the call as first stored */
  logCall(body: ManualCallRequest): Promise<CallListItem>;
  /** FD-19's search, as the Patients page calls it */
  searchPatients(q: string): Promise<PatientListItem[]>;
}

export const callsClient: CallsClient = {
  list: (query) => api('GET /api/calls', { query }),
  get: async (id) => (await api('GET /api/calls/:id', { params: { id: String(id) } })).call,
  settings: () => api('GET /api/voice/settings'),
  saveSettings: (body) => api('PUT /api/voice/settings', { body }),
  slots: (teamKey) => api('GET /api/calls/callback-slots', { query: { team_key: teamKey } }),
  callback: async (body) => (await api('POST /api/calls/callback', { body })).callback,
  logCall: async (body) => (await api('POST /api/calls/manual', { body })).call,
  searchPatients: async (q) => (await api('GET /api/patients', { query: { q, limit: SEARCH_RESULTS } })).patients,
};

/** A refused request's code (the server's), or `network`: what the dialog reads through callbackErrorText and the console may carry. */
export const failureCode = (err: unknown): string => (err instanceof ApiError ? err.code : 'network');
