import type { PatientListItem, PatientSuggestion, PublicHitView, ReputationApi, ReputationSummary, ReviewView } from '@contracts';
import { api } from '../../lib/api';

// The Reputation page's server calls (plan FD-70): Part 1's `/api/reviews` routes and FD-19's patient search.
// `ReputationClient` is the one place a test stands in for the server: a component takes it and defaults to the real calls.

type Listing = ReputationApi['GET /api/reviews']['res'];
type ListQuery = ReputationApi['GET /api/reviews']['query'];

const SEARCH_RESULTS = 8;

export interface ReputationClient {
  list(query: ListQuery): Promise<Listing>;
  summary(): Promise<ReputationSummary>;
  /** the public check of the reply box's words; the only place those words go before a post */
  check(text: string, greetName: string | null): Promise<PublicHitView[]>;
  regenerate(id: number): Promise<ReviewView>;
  /** staff only */
  reply(id: number, body: string, clientRef: string): Promise<ReviewView>;
  /** No reply needed; staff only */
  dismiss(id: number): Promise<ReviewView>;
  /** Who might this be?; staff only, asked on that click alone */
  suggestions(id: number): Promise<PatientSuggestion[]>;
  /** Open follow-up; staff only. Answers the operations item's conversation id. */
  followUp(id: number, patientId: string | null): Promise<number>;
  /** FD-19's search, as the Patients page calls it */
  searchPatients(q: string): Promise<PatientListItem[]>;
}

const id = (n: number) => ({ id: String(n) });

export const reputationClient: ReputationClient = {
  list: (query) => api('GET /api/reviews', { query }),
  summary: () => api('GET /api/reviews/summary'),
  check: async (text, greetName) => (await api('POST /api/reviews/check', { body: { text, greet_name: greetName } })).hits,
  regenerate: async (n) => (await api('POST /api/reviews/:id/regenerate', { params: id(n) })).review,
  reply: async (n, body, clientRef) => (await api('POST /api/reviews/:id/reply', { params: id(n), body: { body, client_ref: clientRef } })).review,
  dismiss: async (n) => (await api('POST /api/reviews/:id/dismiss', { params: id(n) })).review,
  suggestions: async (n) => (await api('POST /api/reviews/:id/suggestions', { params: id(n) })).suggestions,
  followUp: async (n, patientId) => (await api('POST /api/reviews/:id/follow-up', { params: id(n), body: { patient_id: patientId } })).conversation_id,
  searchPatients: async (q) => (await api('GET /api/patients', { query: { q, limit: SEARCH_RESULTS } })).patients,
};
