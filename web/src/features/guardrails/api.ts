import { api } from '../../lib/api';

// The Guardrails page's calls. Every one goes to /api/guardrails.

export const fetchGuardrails = () => api('GET /api/guardrails');

export const switchGuardrail = (id: string, on: boolean) => api('PUT /api/guardrails/:id', { params: { id }, body: { on } });

export const tryPhrase = (text: string, direction: 'in' | 'out') => api('POST /api/guardrails/try', { body: { text, direction } });
