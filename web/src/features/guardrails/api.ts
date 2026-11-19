import type { CustomGuardrailBody } from '@contracts';
import { api } from '../../lib/api';

// The Guardrails page's calls. Every one goes to /api/guardrails.

export const fetchGuardrails = () => api('GET /api/guardrails');

export const switchGuardrail = (id: string, on: boolean) => api('PUT /api/guardrails/:id', { params: { id }, body: { on } });

// FD-168: an admin's wording of a card's rule, and the practice's own cards.
export const saveRule = (id: string, rule: string) => api('PUT /api/guardrails/:id/rule', { params: { id }, body: { rule } });

export const resetRule = (id: string) => api('DELETE /api/guardrails/:id/rule', { params: { id } });

export const addCustom = (body: CustomGuardrailBody) => api('POST /api/guardrails/custom', { body });

export const saveCustom = (id: string, body: CustomGuardrailBody) => api('PUT /api/guardrails/custom/:id', { params: { id }, body });

export const deleteCustom = (id: string) => api('DELETE /api/guardrails/custom/:id', { params: { id } });

export const tryPhrase = (text: string, direction: 'in' | 'out') => api('POST /api/guardrails/try', { body: { text, direction } });
