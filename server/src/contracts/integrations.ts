// Integrations (spec §6.2): the LLM, channel and connector settings, admin only. Secrets are write-only: a response
// says whether each one is set, never its value.

import type { IsoTime } from './common.js';
import type { ConnectorStatus } from './connectors.js';
import type { CheckResult, LlmProvider, ModelChoices, ModelTask, ToolDef } from './llm.js';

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

/** The Integrations screen's four groups (FD-83). */
export type IntegrationCategory = 'ai' | 'channels' | 'practice' | 'growth';

export interface CatalogProvider {
  provider: string;
  label: string;
  kind: IntegrationKind;
  /** the roles a row of this provider may hold here; empty for an LLM provider */
  roles: string[];
  secrets: string[];
  /** each secret's label, e.g. "Auth header", "Webhook signing secret" */
  secret_labels: Record<string, string>;
  /** the provider's config fields, from its schema's keys */
  config: { name: string; label: string; type: 'url' | 'text' }[];
  badge: 'no_baa' | null;
  /** part of the app: no secrets, nothing to connect */
  built_in: boolean;
}

export interface IntegrationCatalog {
  categories: { key: IntegrationCategory; label: string; providers: CatalogProvider[]; rows: number[] /* integration ids, in order */ }[];
  roles: (ConnectorStatus & { category: IntegrationCategory })[];
  /** env DATA_MODE */
  data_mode: string;
}

export interface ToolRow {
  tool: string;
  in_contract: boolean;
  schema_ok: boolean;
  allowed: boolean;
  /** the role contract names it */
  required: boolean;
  /** false: a contract tool the server's last listing left out; it keeps its row and its choice, and counts as missing */
  listed: boolean;
  synced_at: IsoTime;
}

export interface ToolsView {
  rows: ToolRow[];
  /** blocked: contract tools stored allowed = false */
  check: { available: number; total: number; missing: string[]; mismatched: string[]; blocked: string[] };
  /** names and counts only */
  summary: string;
}

export interface ModelsView {
  choices: ModelChoices;
  ready: Record<ModelTask, boolean>;
  defaults: ModelChoices;
  providers: { provider: LlmProvider; label: string; key_set: boolean; enabled: boolean }[];
}

export interface IntegrationsScreenApi {
  'GET /api/integrations/catalog': { res: IntegrationCatalog };
  'GET /api/integrations/models': { res: ModelsView };
  'PUT /api/integrations/models': { body: Partial<ModelChoices>; res: ModelsView };
  'POST /api/integrations/models/check': { body: { task: ModelTask }; res: CheckResult };
  'GET /api/integrations/:id/tools': { params: { id: string }; res: ToolsView };
  'POST /api/integrations/:id/tools/sync': { params: { id: string }; res: ToolsView };
  'PUT /api/integrations/:id/tools/:tool': { params: { id: string; tool: string }; body: { allowed: boolean }; res: ToolsView };
}

export interface IntegrationsApi extends IntegrationsScreenApi {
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
  'GET /api/integrations/catalog',
  'GET /api/integrations/models',
  'PUT /api/integrations/models',
  'POST /api/integrations/models/check',
  'GET /api/integrations/:id/tools',
  'POST /api/integrations/:id/tools/sync',
  'PUT /api/integrations/:id/tools/:tool',
] as const satisfies readonly (keyof IntegrationsApi)[];

/** The admin's view of the connectors' read tools (FD-12; moved here from the retired playground by FD-92). */
export interface IntegrationToolsResponse {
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
