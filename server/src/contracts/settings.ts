// App settings and the admin settings API.

import type { ConnectorStatus } from './connectors.js';

/** The model per task and the LLM keys are the Integrations screen's (FD-83). */
export interface AppSettings {
  /** E.164 numbers the business session ignores */
  ignore_numbers: string[];
}

export interface SettingsResponse extends AppSettings {
  /** one row per connector role */
  connectors: ConnectorStatus[];
}

export interface IgnoreNumbersRequest {
  numbers: string[];
}

export interface SettingsApi {
  'GET /api/settings': { res: SettingsResponse };
  'PUT /api/settings/ignore-numbers': { body: IgnoreNumbersRequest; res: SettingsResponse };
}

export const SETTINGS_ROUTES = [
  'GET /api/settings',
  'PUT /api/settings/ignore-numbers',
] as const satisfies readonly (keyof SettingsApi)[];
