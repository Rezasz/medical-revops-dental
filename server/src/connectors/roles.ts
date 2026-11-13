// The connector role registry (spec §6.2): each role names its contract, the tools the app may call on whatever
// connector holds the role, with their input and output schemas. Only these tools are ever called.

import type { z } from 'zod';
import { ELIGIBILITY_TOOLS } from '../integrations/contracts/eligibility.js';
import { PAYER_PORTAL_TOOLS } from '../integrations/contracts/payerPortal.js';
import { PMS_TOOLS } from '../integrations/contracts/pms.js';
import { REFERRAL_TOOLS } from '../integrations/contracts/referral.js';
import { REVIEW_TOOLS } from '../integrations/contracts/reviews.js';
import { SOCIAL_TOOLS } from '../integrations/contracts/social.js';
import { VISIBILITY_TOOLS } from '../integrations/contracts/visibility.js';
import { ADS_TOOLS } from '../integrations/contracts/ads.js';

export interface RoleTool {
  kind: 'read' | 'write';
  input: z.ZodObject;
  output: z.ZodType;
  description: string;
}

export interface RoleContract {
  label: string;
  tools: Record<string, RoleTool>;
}

// One entry per line; later tasks add their roles.
export const CONNECTOR_ROLES = {
  pms: { label: 'Practice management', tools: PMS_TOOLS },
  eligibility: { label: 'Insurance eligibility', tools: ELIGIBILITY_TOOLS },
  payer_portal: { label: 'Payer portals', tools: PAYER_PORTAL_TOOLS },
  referral_network: { label: 'Referral network', tools: REFERRAL_TOOLS },
  reviews: { label: 'Review platforms', tools: REVIEW_TOOLS },
  social: { label: 'Social accounts', tools: SOCIAL_TOOLS },
  visibility: { label: 'Search visibility', tools: VISIBILITY_TOOLS },
  ads: { label: 'Paid ads', tools: ADS_TOOLS },
} as const satisfies Record<string, RoleContract>;

export type ConnectorRole = keyof typeof CONNECTOR_ROLES;
type ToolsOf<R extends ConnectorRole> = (typeof CONNECTOR_ROLES)[R]['tools'];
export type ToolName<R extends ConnectorRole> = keyof ToolsOf<R> & string;
export type ToolInput<R extends ConnectorRole, N extends ToolName<R>> = ToolsOf<R>[N] extends { input: infer I extends z.ZodType }
  ? z.input<I>
  : never;
export type ToolOutput<R extends ConnectorRole, N extends ToolName<R>> = ToolsOf<R>[N] extends { output: infer O extends z.ZodType }
  ? z.output<O>
  : never;

export function isConnectorRole(value: unknown): value is ConnectorRole {
  return typeof value === 'string' && Object.hasOwn(CONNECTOR_ROLES, value);
}

/** The role's contract, widened for code that walks every tool. */
export function roleContract(role: ConnectorRole): RoleContract {
  return CONNECTOR_ROLES[role];
}

/** A tool of the role's contract by name; undefined for any other name (a prototype key included). */
export function roleTool(role: ConnectorRole, tool: string): RoleTool | undefined {
  const tools = roleContract(role).tools;
  return Object.hasOwn(tools, tool) ? tools[tool] : undefined;
}
