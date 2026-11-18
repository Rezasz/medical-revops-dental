// The Integrations screen's catalog (FD-83, spec §6.2): the four categories, where each provider and each connector
// role sits, the labels of their config fields and secrets, and their badges. An LLM provider is an AI model and a
// channel provider a channel, by its kind; a connector sits by its role. A new role fails typecheck until it is placed.

import type { ConnectorRole } from '../connectors/roles.js';
import type { CatalogProvider, IntegrationCategory } from '../contracts.js';
import { PROVIDERS, type ProviderSpec } from './providers.js';

export const CATEGORIES: readonly { key: IntegrationCategory; label: string }[] = [
  { key: 'ai', label: 'AI models' },
  { key: 'channels', label: 'Channels' },
  { key: 'practice', label: 'Practice systems' },
  { key: 'growth', label: 'Growth platforms' },
];

// One entry per line.
export const CONNECTOR_CATEGORY = {
  pms: 'practice',
  eligibility: 'practice',
  payer_portal: 'practice',
  referral_network: 'practice',
  ads: 'growth',
  social: 'growth',
  reviews: 'growth',
  visibility: 'growth',
} as const satisfies Record<ConnectorRole, 'practice' | 'growth'>;

/** What a provider's row shows beyond its fields; a provider with no line has neither. One entry per line. */
const PROVIDER_EXTRAS: Partial<Record<string, { badge?: 'no_baa'; built_in?: boolean }>> = {
  // WhatsApp's terms give no BAA: shown always, blocking nothing (spec §6.2).
  whatsapp_business: { badge: 'no_baa' },
  webchat: { built_in: true },
};

/** Each config field's label and input type, by field name. One entry per line. */
export const FIELD_LABELS: Record<string, { label: string; type: 'url' | 'text' }> = {
  url: { label: 'Server URL', type: 'url' },
  base_url: { label: 'Base URL', type: 'url' },
  from_number: { label: 'From number', type: 'text' },
  from_address: { label: 'From address', type: 'text' },
  account_sid: { label: 'Account SID', type: 'text' },
  messaging_service_sid: { label: 'Messaging Service SID (optional)', type: 'text' },
};

/** Each secret's label, by secret name (PM consult 44 for the webhook's). One entry per line. */
export const SECRET_LABELS: Record<string, string> = {
  api_key: 'API key',
  auth_header: 'Auth header',
  webhook_secret: 'Webhook signing secret',
  auth_token: 'Auth Token',
  infobip_webhook_secret: 'Webhook secret',
};

function catalogEntry(provider: string, spec: ProviderSpec, roles: string[]): CatalogProvider {
  const extras = PROVIDER_EXTRAS[provider] ?? {};
  return {
    provider,
    label: spec.label,
    kind: spec.kind,
    roles,
    secrets: [...spec.secrets],
    secret_labels: Object.fromEntries(spec.secrets.map((s) => [s, SECRET_LABELS[s] ?? s])),
    config: Object.keys(spec.config.shape).map((name) => ({ name, label: FIELD_LABELS[name]?.label ?? name, type: FIELD_LABELS[name]?.type ?? 'text' })),
    badge: extras.badge ?? null,
    built_in: extras.built_in ?? false,
  };
}

const roleCategory = (role: string): IntegrationCategory | undefined =>
  Object.hasOwn(CONNECTOR_CATEGORY, role) ? CONNECTOR_CATEGORY[role as ConnectorRole] : undefined;

/** The providers a category offers. A connector provider appears in each category that holds one of its roles, with those roles only. */
export function catalogProviders(category: IntegrationCategory): CatalogProvider[] {
  const out: CatalogProvider[] = [];
  for (const [provider, spec] of Object.entries(PROVIDERS)) {
    if (spec.kind === 'llm' && category === 'ai') out.push(catalogEntry(provider, spec, []));
    if (spec.kind === 'channel' && category === 'channels') out.push(catalogEntry(provider, spec, [...(spec.roles ?? [])]));
    if (spec.kind === 'connector') {
      const roles = (spec.roles ?? []).filter((r) => roleCategory(r) === category);
      if (roles.length > 0) out.push(catalogEntry(provider, spec, roles));
    }
  }
  return out;
}
