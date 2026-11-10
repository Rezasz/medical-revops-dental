// Integrations (spec §6.2): the LLM, channel and connector settings, admin only. Secrets are write-only: a response
// says whether each one is set, never its value.

import type { IsoTime } from './common.js';

export type IntegrationKind = 'llm' | 'channel' | 'connector';
export type IntegrationStatus = 'untested' | 'ok' | 'error';

export interface IntegrationSecretView {
  name: string;
  set: boolean;
  updated_at: IsoTime | null;
}

export interface IntegrationView {
  id: number;
  kind: IntegrationKind;
  provider: string;
  role: string | null;
  name: string;
  /** non-secret settings, validated by the provider's schema */
  config: Record<string, unknown>;
  enabled: boolean;
  status: IntegrationStatus;
  last_tested_at: IsoTime | null;
  /** the error class name of the last failed test, never its message */
  last_error_class: string | null;
  /** at most 200 characters of names and counts, e.g. "11 of 11 actions available" */
  last_test_summary: string | null;
  secrets: IntegrationSecretView[];
}

export interface IntegrationsResponse {
  integrations: IntegrationView[];
}

export interface IntegrationCreateRequest {
  kind: IntegrationKind;
  provider: string;
  role?: string | null;
  name: string;
  config?: Record<string, unknown>;
}

export interface IntegrationPatchRequest {
  name?: string;
  config?: Record<string, unknown>;
}

export interface IntegrationSecretRequest {
  /** 1 to 4096 characters; stored sealed and never returned */
  value: string;
}

export interface IntegrationsApi {
  'GET /api/integrations': { res: IntegrationsResponse };
  'POST /api/integrations': { body: IntegrationCreateRequest; res: IntegrationView };
  'PATCH /api/integrations/:id': { params: { id: string }; body: IntegrationPatchRequest; res: IntegrationView };
  'PUT /api/integrations/:id/secrets/:name': { params: { id: string; name: string }; body: IntegrationSecretRequest; res: null };
  'DELETE /api/integrations/:id/secrets/:name': { params: { id: string; name: string }; res: null };
  'POST /api/integrations/:id/enable': { params: { id: string }; res: IntegrationView };
  'POST /api/integrations/:id/disable': { params: { id: string }; res: IntegrationView };
  'POST /api/integrations/:id/test': { params: { id: string }; res: IntegrationView };
}

export const INTEGRATIONS_ROUTES = [
  'GET /api/integrations',
  'POST /api/integrations',
  'PATCH /api/integrations/:id',
  'PUT /api/integrations/:id/secrets/:name',
  'DELETE /api/integrations/:id/secrets/:name',
  'POST /api/integrations/:id/enable',
  'POST /api/integrations/:id/disable',
  'POST /api/integrations/:id/test',
] as const satisfies readonly (keyof IntegrationsApi)[];
