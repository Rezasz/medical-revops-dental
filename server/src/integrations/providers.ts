// The provider registry (spec §6.2): which config fields and which secret names each provider takes. Config schemas
// are strict, so a secret can never be parked in the readable config. FD-12 adds connectors and FD-15 channels.

import { z } from 'zod';
import { CONNECTOR_ROLES } from '../connectors/roles.js';
import { checkConnectorUrl } from '../connectors/safeFetch.js';
import type { IntegrationKind } from '../contracts.js';
import { normalisePhone } from '../lib/phone.js';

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

/** An http(s) URL with no user or password in it; where it may connect is checked again on every request. */
const connectorUrl = z
  .string()
  .max(2000)
  .refine((v) => {
    try {
      checkConnectorUrl(v);
      return true;
    } catch {
      return false;
    }
  });

/** The practice's own number, already E.164 (normalisePhone leaves it as it is). */
const e164 = z.string().refine((v) => normalisePhone(v) === v);

/**
 * FD-155: Infobip's API host, the account's own or the shared one, https only, as infobipSms.ts's INFOBIP_BASE_URL (only
 * the registry may import a provider module); the provider checks it again on every request.
 */
const infobipBaseUrl = z.string().regex(/^https:\/\/(?:[a-z0-9]+\.)?api\.infobip\.com\/?$/);

/** FD-154: Twilio's account and messaging-service ids, as they appear in its console. */
const twilioSid = (prefix: 'AC' | 'MG') => z.string().regex(new RegExp(`^${prefix}[0-9a-fA-F]{32}$`));

// One entry per line.
export const PROVIDERS: Record<string, ProviderSpec> = {
  openai: { kind: 'llm', label: 'OpenAI', config: noConfig, secrets: ['api_key'] },
  deepinfra: { kind: 'llm', label: 'DeepInfra', config: noConfig, secrets: ['api_key'] },
  mcp: { kind: 'connector', label: 'MCP connector', config: z.object({ url: connectorUrl }).strict(), secrets: ['auth_header', 'webhook_secret'], roles: Object.keys(CONNECTOR_ROLES) },
  mock_sms: { kind: 'channel', label: 'Mock SMS', config: z.object({ base_url: connectorUrl, from_number: e164 }).strict(), secrets: ['api_key', 'webhook_secret'], roles: ['sms'] },
  mock_email: { kind: 'channel', label: 'Mock email', config: z.object({ base_url: connectorUrl, from_address: z.email() }).strict(), secrets: ['api_key', 'webhook_secret'], roles: ['email'] },
  mock_voice: { kind: 'channel', label: 'Mock voice', config: z.object({ base_url: connectorUrl, from_number: e164 }).strict(), secrets: ['api_key', 'webhook_secret'], roles: ['voice'] },
  whatsapp_business: { kind: 'channel', label: 'WhatsApp Business', config: noConfig, secrets: [], roles: ['whatsapp'] },
  webchat: { kind: 'channel', label: 'Website chat', config: noConfig, secrets: [], roles: ['webchat'] },
  social_inbox: { kind: 'channel', label: 'Social inbox', config: noConfig, secrets: [], roles: ['social'] },
  twilio_sms: { kind: 'channel', label: 'Twilio SMS', config: z.object({ account_sid: twilioSid('AC'), from_number: e164, messaging_service_sid: twilioSid('MG').optional() }).strict(), secrets: ['auth_token'], roles: ['sms'] },
  infobip_sms: { kind: 'channel', label: 'Infobip SMS', config: z.object({ base_url: infobipBaseUrl, from_number: e164 }).strict(), secrets: ['api_key', 'infobip_webhook_secret'], roles: ['sms'] },
};
