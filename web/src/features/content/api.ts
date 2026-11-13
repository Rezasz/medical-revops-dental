import type { BlockReason, ContentApi, ContentHitView, ContentInput, ContentItem, GenerateInput, IsoTime, PatientListItem, QuotableReview } from '@contracts';
import { api } from '../../lib/api';

// The Content page's server calls (plan FD-75): Part 1's `/api/content` routes, FD-77's Publish now and FD-19's patient
// search.
// `ContentClient` is the one place a test stands in for the server: a component takes it and defaults to the real calls.

type Listing = ContentApi['GET /api/content']['res'];
type ListQuery = ContentApi['GET /api/content']['query'];

const SEARCH_RESULTS = 8;

export interface ContentClient {
  list(query: ListQuery): Promise<Listing>;
  get(id: number): Promise<ContentItem>;
  create(input: ContentInput): Promise<ContentItem>;
  /** `input.version` is the one the editor started from: a moved item is 409 stale */
  update(id: number, input: ContentInput): Promise<ContentItem>;
  remove(id: number): Promise<void>;
  generate(input: GenerateInput): Promise<ContentItem>;
  /** the content check of the editor's words; the only place those words go before a save */
  check(text: string, featuredPatientId: string | null): Promise<ContentHitView[]>;
  quotable(): Promise<QuotableReview[]>;
  submit(id: number): Promise<ContentItem>;
  /** Check again: once a minute per item */
  consentCheck(id: number): Promise<ContentItem>;
  /** staff only, with the version the approver saw */
  approve(id: number, version: number): Promise<ContentItem>;
  /** staff only */
  decline(id: number, note: string | null): Promise<ContentItem>;
  /** staff only; null unschedules */
  schedule(id: number, at: IsoTime | null): Promise<ContentItem>;
  /** staff only */
  published(id: number): Promise<ContentItem>;
  /** Publish now (FD-77), staff only: every connected account among the item's networks, re-checked first */
  publishNow(id: number): Promise<ContentItem>;
  /** staff only; `clientRef` is the double-submit guard */
  requestConsent(id: number, clientRef: string): Promise<{ item: ContentItem; outcome: 'sent' | 'blocked'; reason: BlockReason | null }>;
  /** FD-19's search, as the Patients page calls it */
  searchPatients(q: string): Promise<PatientListItem[]>;
}

const id = (n: number) => ({ id: String(n) });

export const contentClient: ContentClient = {
  list: (query) => api('GET /api/content', { query }),
  get: async (n) => (await api('GET /api/content/:id', { params: id(n) })).item,
  create: async (input) => (await api('POST /api/content', { body: input })).item,
  update: async (n, input) => (await api('PUT /api/content/:id', { params: id(n), body: input })).item,
  remove: async (n) => {
    await api('DELETE /api/content/:id', { params: id(n) });
  },
  generate: async (input) => (await api('POST /api/content/generate', { body: input })).item,
  check: async (text, featuredPatientId) => (await api('POST /api/content/check', { body: { text, featured_patient_id: featuredPatientId } })).hits,
  quotable: async () => (await api('GET /api/content/quotable-reviews')).reviews,
  submit: async (n) => (await api('POST /api/content/:id/submit', { params: id(n) })).item,
  consentCheck: async (n) => (await api('POST /api/content/:id/consent-check', { params: id(n) })).item,
  approve: async (n, version) => (await api('POST /api/content/:id/approve', { params: id(n), body: { version } })).item,
  decline: async (n, note) => (await api('POST /api/content/:id/decline', { params: id(n), body: { note } })).item,
  schedule: async (n, at) => (await api('POST /api/content/:id/schedule', { params: id(n), body: { at } })).item,
  published: async (n) => (await api('POST /api/content/:id/published', { params: id(n) })).item,
  publishNow: async (n) => (await api('POST /api/content/:id/publish', { params: id(n) })).item,
  requestConsent: (n, clientRef) => api('POST /api/content/:id/request-consent', { params: id(n), body: { client_ref: clientRef } }),
  searchPatients: async (q) => (await api('GET /api/patients', { query: { q, limit: SEARCH_RESULTS } })).patients,
};

/** A refusal's code, and only the code, for the console. */
export function failureCode(err: unknown): string {
  return err !== null && typeof err === 'object' && 'code' in err && typeof err.code === 'string' ? err.code : err instanceof Error ? err.name : 'error';
}
