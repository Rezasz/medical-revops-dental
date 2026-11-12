import type { Scenario, ScenarioWrite } from '@contracts';
import { api } from '../../lib/api';

// The Scenarios page's calls. Every one goes to /api/scenarios.

export const fetchScenarios = () => api('GET /api/scenarios');

export const fetchActions = () => api('GET /api/scenarios/actions');

export const createScenario = (body: Scenario) => api('POST /api/scenarios', { body });

export const updateScenario = (key: string, body: ScenarioWrite) => api('PUT /api/scenarios/:key', { params: { key }, body });

export const deleteScenario = (key: string) => api('DELETE /api/scenarios/:key', { params: { key } });

// The diagram's guardrail cards: any signed-in user may read them (the Guardrails page's own call).
export const fetchGuardrailCards = () => api('GET /api/guardrails');
