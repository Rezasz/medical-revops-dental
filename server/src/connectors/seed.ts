// Seeds a connector for each mock at boot when SEED_CONNECTORS=mocks (spec §6.2): enabled, its auth header sealed in
// the integrations store, audited as the system's doing. Idempotent: a role that has any connector row is left alone,
// so an admin's own connector, or a seeded one they changed or turned off, is never touched.

import { recordAudit } from '../audit/index.js';
import { tx, type Db } from '../db/core.js';
import type { Env } from '../env.js';
import { createIntegration, NameTakenError, setEnabled, setSecret } from '../integrations/store.js';
import type { ConnectorRole } from './roles.js';

// One line per mock; later tasks add theirs.
// `webhookSecretEnv` names the variable whose value is sealed as the connector's `webhook_secret`, which signs the mock's
// webhooks to /webhooks/connectors/:role/mock (FD-70).
export const MOCK_CONNECTOR_SEEDS: readonly { role: ConnectorRole; name: string; path: string; tokenEnv: string; webhookSecretEnv?: string }[] = [
  { role: 'pms', name: 'Dentrix (mock)', path: '/mcp/dentrix', tokenEnv: 'MOCK_DENTRIX_TOKEN' },
  { role: 'eligibility', name: 'Eligibility clearinghouse (mock)', path: '/mcp/eligibility', tokenEnv: 'MOCK_ELIGIBILITY_TOKEN' },
  { role: 'payer_portal', name: 'Payer portals (mock)', path: '/mcp/payer-portal', tokenEnv: 'MOCK_PAYER_PORTAL_TOKEN' },
  { role: 'referral_network', name: 'Referral network (mock)', path: '/mcp/referral-network', tokenEnv: 'MOCK_REFERRAL_NETWORK_TOKEN' },
  { role: 'reviews', name: 'Review platforms (mock)', path: '/mcp/reviews', tokenEnv: 'MOCK_REVIEWS_TOKEN', webhookSecretEnv: 'MOCK_REVIEWS_WEBHOOK_SECRET' },
  { role: 'social', name: 'Social networks (mock)', path: '/mcp/social', tokenEnv: 'MOCK_SOCIAL_TOKEN', webhookSecretEnv: 'MOCK_SOCIAL_WEBHOOK_SECRET' },
  { role: 'visibility', name: 'Search visibility (mock)', path: '/mcp/visibility', tokenEnv: 'MOCK_VISIBILITY_TOKEN' },
  { role: 'ads', name: 'Ads (mock)', path: '/mcp/ads', tokenEnv: 'MOCK_ADS_TOKEN', webhookSecretEnv: 'MOCK_ADS_WEBHOOK_SECRET' },
];

/** The value of an env variable a seed names; undefined when it is not a variable this env holds or it is blank. */
function tokenOf(env: Env, name: string): string | undefined {
  const value: unknown = Object.hasOwn(env, name) ? (env as Record<string, unknown>)[name] : undefined;
  return typeof value === 'string' && value !== '' ? value : undefined;
}

export function seedConnectorsFromEnv(db: Db, env: Env, key: Buffer): { created: ConnectorRole[] } {
  const created: ConnectorRole[] = [];
  if (env.SEED_CONNECTORS !== 'mocks' || !env.MOCKS_URL) return { created };
  const system = { kind: 'system' as const };
  for (const seed of MOCK_CONNECTOR_SEEDS) {
    const token = tokenOf(env, seed.tokenEnv);
    if (!token) continue;
    const taken = db.prepare("SELECT 1 FROM integrations WHERE kind = 'connector' AND role = ? LIMIT 1").get(seed.role);
    if (taken) continue;
    try {
      tx(db, () => {
        const view = createIntegration(db, {
          kind: 'connector',
          provider: 'mcp',
          role: seed.role,
          name: seed.name,
          config: { url: new URL(seed.path, env.MOCKS_URL).href },
        });
        const target = { kind: 'integration', id: view.id };
        recordAudit(db, { actor: system, action: 'integration.create', target, detail: { kind: view.kind, provider: view.provider } });
        setSecret(db, key, view.id, 'auth_header', `Bearer ${token}`);
        recordAudit(db, { actor: system, action: 'integration.secret_set', target, detail: { secret: 'auth_header' } });
        const webhookSecret = seed.webhookSecretEnv === undefined ? undefined : tokenOf(env, seed.webhookSecretEnv);
        if (webhookSecret !== undefined) {
          setSecret(db, key, view.id, 'webhook_secret', webhookSecret);
          recordAudit(db, { actor: system, action: 'integration.secret_set', target, detail: { secret: 'webhook_secret' } });
        }
        setEnabled(db, view.id, true);
        recordAudit(db, { actor: system, action: 'integration.enable', target });
      });
      created.push(seed.role);
    } catch (err) {
      // Another integration already has the seed's name: leave it to the admin rather than stop the boot.
      if (err instanceof NameTakenError) continue;
      throw err;
    }
  }
  return { created };
}
