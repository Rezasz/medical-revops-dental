// Integrations (spec §6.2): the LLM, channel and connector settings, admin only. Secrets are write-only: a response
// says whether each one is set, never its value.

import type { IsoTime } from './common.js';
import type { ConnectorStatus } from './connectors.js';
import type { LlmProvider, ToolDef } from './llm.js';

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

/** The admin's view of the connectors' read tools (FD-12; moved here from the retired playground by FD-92). */
export interface IntegrationToolsResponse {
  llm_provider: LlmProvider;
  llm_model: string;
  connectors: ConnectorStatus[];
  /** named <role>__<tool>, with the tool's input JSON schema as parameters; write tools are never listed */
  tools: ToolDef[];
}

export interface IntegrationToolCallRequest {
  /** <role>__<tool>, one of IntegrationToolsResponse.tools */
  name: string;
  arguments: Record<string, unknown>;
}

/** `result` is the tool's output as JSON, parsed by the role contract; `error` is a connector error code. */
export type IntegrationToolCallResponse = { ok: true; result: string; ms: number } | { ok: false; error: string; ms: number };

// A list of their own: they keep the app's error handler and a guard before the handler, unlike the store's routes above.
export interface IntegrationToolsApi {
  'GET /api/integrations/tools': { res: IntegrationToolsResponse };
  'POST /api/integrations/tools/call': { body: IntegrationToolCallRequest; res: IntegrationToolCallResponse };
}

export const INTEGRATION_TOOLS_ROUTES = [
  'GET /api/integrations/tools',
  'POST /api/integrations/tools/call',
] as const satisfies readonly (keyof IntegrationToolsApi)[];
