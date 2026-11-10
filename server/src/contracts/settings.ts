// App settings and the admin settings API.

import type { CheckResult, LlmProvider } from './llm.js';
import type { ConnectorStatus } from './connectors.js';

export interface AppSettings {
  llm_provider: LlmProvider;
  llm_model: string;
  auto_assign_round_robin: boolean;
  /** E.164 numbers the business session ignores */
  ignore_numbers: string[];
}

export interface SettingsResponse extends AppSettings {
  /** one row per connector role */
  connectors: ConnectorStatus[];
  /** which providers have an API key configured (keys themselves never leave the server) */
  providers_configured: Record<LlmProvider, boolean>;
}

export interface LlmSettingsRequest {
  provider: LlmProvider;
  model: string;
}

export type LlmSaveResponse = { ok: true; settings: SettingsResponse } | { ok: false; error: string };

export interface ToggleRequest {
  enabled: boolean;
}

export interface IgnoreNumbersRequest {
  numbers: string[];
}

export interface SettingsApi {
  'GET /api/settings': { res: SettingsResponse };
  'PUT /api/settings/llm': { body: LlmSettingsRequest; res: LlmSaveResponse };
  'POST /api/settings/llm/check': { body: LlmSettingsRequest; res: CheckResult };
  'PUT /api/settings/auto-assign': { body: ToggleRequest; res: SettingsResponse };
  'PUT /api/settings/ignore-numbers': { body: IgnoreNumbersRequest; res: SettingsResponse };
}

export const SETTINGS_ROUTES = [
  'GET /api/settings',
  'PUT /api/settings/llm',
  'POST /api/settings/llm/check',
  'PUT /api/settings/auto-assign',
  'PUT /api/settings/ignore-numbers',
] as const satisfies readonly (keyof SettingsApi)[];
