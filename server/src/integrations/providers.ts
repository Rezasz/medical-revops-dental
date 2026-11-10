// The provider registry (spec §6.2): which config fields and which secret names each provider takes. Config schemas
// are strict, so a secret can never be parked in the readable config. FD-12 adds connectors and FD-15 channels.

import { z } from 'zod';
import type { IntegrationKind } from '../contracts.js';

export interface ProviderSpec {
  kind: IntegrationKind;
  label: string;
  /** the non-secret settings; strict, so unknown keys are refused */
  config: z.ZodObject;
  /** the secret names this provider takes, stored sealed */
  secrets: readonly string[];
  /** the roles a connector or channel of this provider may hold; LLM providers hold none */
  roles?: readonly string[];
}

const noConfig = z.object({}).strict();

// One entry per line.
export const PROVIDERS: Record<string, ProviderSpec> = {
  openai: { kind: 'llm', label: 'OpenAI', config: noConfig, secrets: ['api_key'] },
  deepinfra: { kind: 'llm', label: 'DeepInfra', config: noConfig, secrets: ['api_key'] },
};
