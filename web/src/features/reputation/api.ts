import type { PatientListItem, PatientSuggestion, PlatformView, PublicHitView, ReputationApi, ReputationSummary, ReviewLinkSettings, ReviewRequestsView, ReviewView } from '@contracts';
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

/**
 * The Requests and Platforms tabs' server calls (plan FD-71). A tab takes this and defaults to the real calls, so a test
 * stands in for the server in one place.
 */
export interface RequestsClient {
  view(): Promise<ReviewRequestsView>;
  /** admins only */
  saveLinks(links: ReviewLinkSettings): Promise<ReviewRequestsView>;
  platforms(): Promise<{ connector: boolean; platforms: PlatformView[] }>;
  /** admins only; answers the platforms as the resync left them */
  connect(key: PlatformView['key']): Promise<PlatformView[]>;
  disconnect(key: PlatformView['key']): Promise<PlatformView[]>;
}

export const requestsClient: RequestsClient = {
  view: () => api('GET /api/review-requests'),
  saveLinks: (links) => api('PUT /api/review-requests/links', { body: links }),
  platforms: () => api('GET /api/reviews/platforms'),
  connect: async (key) => (await api('POST /api/reviews/platforms/:key/connect', { params: { key } })).platforms,
  disconnect: async (key) => (await api('POST /api/reviews/platforms/:key/disconnect', { params: { key } })).platforms,
};
