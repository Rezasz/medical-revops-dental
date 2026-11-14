import { describe, expect, it } from 'vitest';
import { CONNECTOR_ROLES } from '../connectors/roles.js';
import { catalogProviders, CONNECTOR_CATEGORY, FIELD_LABELS, SECRET_LABELS } from './catalog.js';
import { PROVIDERS } from './providers.js';

describe('integrations catalog', () => {
  it('every config field and every secret of every provider has its own label', () => {
    for (const [provider, spec] of Object.entries(PROVIDERS)) {
      for (const field of Object.keys(spec.config.shape)) expect(Object.hasOwn(FIELD_LABELS, field), `${provider}.${field}`).toBe(true);
      for (const secret of spec.secrets) expect(Object.hasOwn(SECRET_LABELS, secret), `${provider} secret ${secret}`).toBe(true);
    }
    expect(SECRET_LABELS.webhook_secret).toBe('Webhook signing secret');
    expect(SECRET_LABELS.auth_header).toBe('Auth header');
  });

  it('places every connector role in practice or growth, and offers it there only', () => {
    expect(Object.keys(CONNECTOR_CATEGORY).sort()).toEqual(Object.keys(CONNECTOR_ROLES).sort());
    const practice = catalogProviders('practice').flatMap((p) => p.roles);
    const growth = catalogProviders('growth').flatMap((p) => p.roles);
    expect(practice).toEqual(['pms', 'eligibility', 'payer_portal', 'referral_network']);
    expect(growth.sort()).toEqual(['ads', 'reviews', 'social', 'visibility']);
    expect(catalogProviders('ai').flatMap((p) => p.roles)).toEqual([]);
  });
});
