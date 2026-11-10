// Connectors (spec §6.2): which connector holds each role, and how its last test went. No routes of its own: the
// settings and the integrations tool responses carry these rows, and the integrations routes change connectors.

import type { IsoTime } from './common.js';

/** One row per role in the connector role registry. */
export interface ConnectorStatus {
  role: string;
  /** the role's label, e.g. "Practice management" */
  label: string;
  /** the enabled connector holding the role, else the most recent one; null when there is none */
  integration_id: number | null;
  name: string | null;
  /** missing: no connector for the role; disabled: none enabled; else the enabled connector's test status */
  state: 'missing' | 'disabled' | 'untested' | 'ok' | 'error';
  last_tested_at: IsoTime | null;
  last_error_class: string | null;
  last_test_summary: string | null;
}

export interface ConnectorsApi {}

export const CONNECTORS_ROUTES = [] as const satisfies readonly (keyof ConnectorsApi)[];
