import type { PlaygroundChannel } from '@contracts';
import { api } from '../../lib/api';

// The page's calls. Every one goes to the Playground's own routes, except the patient search (FD-19's list).

const PATIENT_RESULTS = 8;

export const fetchOpeners = (scenario: string | null) => api('GET /api/playground/openers', { query: scenario ? { scenario } : {} });

export const fetchSessions = () => api('GET /api/playground/sessions');

export const createSession = (body: { channel: PlaygroundChannel; patient_id: string | null; scenario_key: string | null }) =>
  api('POST /api/playground/sessions', { body });

export const fetchSession = (id: number) => api('GET /api/playground/sessions/:id', { params: { id: String(id) } });

export const sendMessage = (id: number, body: string) => api('POST /api/playground/sessions/:id/messages', { params: { id: String(id) }, body: { body } });

export const deleteSession = (id: number) => api('DELETE /api/playground/sessions/:id', { params: { id: String(id) } });

export const searchPatients = (q: string) => api('GET /api/patients', { query: { q, limit: PATIENT_RESULTS } });
