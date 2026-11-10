// The channel registry (spec §6.3): the app asks it for a channel's provider. One enabled channel integration holds
// each role (the integrations store's index); the providers are built from them on first ask and dropped on
// reload(), which the integrations routes call after any change to a channel. Also the mock providers' testers.

import type { Channel } from '../contracts.js';
import { connectorAllowHosts } from '../connectors/registry.js';
import { createSafeFetch, MAX_RESPONSE_BYTES, UnsafeRequestError, type FetchLike } from '../connectors/safeFetch.js';
import type { AppDeps } from '../deps.js';
import type { Env } from '../env.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { getIntegration, readSecret } from '../integrations/store.js';
import type { IntegrationTester } from '../integrations/testing.js';
import { createMockEmailProvider } from './mockEmail.js';
import { CHANNEL_SEND_TIMEOUT_MS, createMockSmsProvider, type MockProviderOptions } from './mockSms.js';
import type { ChannelProvider } from './types.js';

export interface ChannelRegistry {
  /** null: no enabled channel holds the role */
  forChannel(channel: Channel): ChannelProvider | null;
  /** drop the providers; the next ask reads the store */
  reload(): void;
  /** The enabled channel's webhook secret, read when asked. Server-internal: never in a response or a log. */
  webhookSecret(channel: 'sms' | 'email'): string | null;
}

/** The channel providers this build has an adapter for: the role each holds and where its config keeps the sender. */
const ADAPTERS: Record<string, { channel: 'sms' | 'email'; from: string; create(o: MockProviderOptions): ChannelProvider }> = {
  mock_sms: { channel: 'sms', from: 'from_number', create: createMockSmsProvider },
  mock_email: { channel: 'email', from: 'from_address', create: createMockEmailProvider },
};

/** FD-12's safe fetch with its allowlist (CONNECTOR_HOST_ALLOWLIST, and MOCKS_URL when the mocks are seeded). */
function channelFetch(env: Env | null): FetchLike {
  return createSafeFetch({ allowHosts: env ? connectorAllowHosts(env) : [], maxResponseBytes: MAX_RESPONSE_BYTES, timeoutMs: CHANNEL_SEND_TIMEOUT_MS });
}

const classOf = (err: unknown): string => (err instanceof Error ? err.constructor.name : typeof err);

// A tester has no deps of its own (its signature is the integrations store's), so it uses the fetch the app's registry
// built; with none, the safe fetch with no allowlist.
let testerFetch: FetchLike | null = null;

/** `GET {base_url}{path}` with the API key: ok "API key accepted"; 401 unauthorized; else unavailable, blocked or timeout. */
function accountTester(path: string): IntegrationTester {
  return async (view, secret, signal) => {
    const base = view.config.base_url;
    if (typeof base !== 'string') return { ok: false, errorClass: 'unavailable' };
    const apiKey = secret('api_key');
    if (!apiKey) return { ok: false, errorClass: 'unauthorized' };
    const fetch = testerFetch ?? channelFetch(null);
    try {
      const res = await fetch(`${base.replace(/\/+$/, '')}${path}`, { method: 'GET', headers: { authorization: `Bearer ${apiKey}` }, signal });
      await res.body?.cancel().catch(() => {});
      if (res.status >= 200 && res.status <= 299) return { ok: true, summary: 'API key accepted' };
      return { ok: false, errorClass: res.status === 401 ? 'unauthorized' : 'unavailable' };
    } catch (err) {
      if (err instanceof UnsafeRequestError) return { ok: false, errorClass: err.reason === 'timeout' ? 'timeout' : 'blocked' };
      return { ok: false, errorClass: signal.aborted ? 'timeout' : 'unavailable' };
    }
  };
}

export const mockSmsTester = accountTester('/sms/v1/account');
export const mockEmailTester = accountTester('/email/v1/account');

export function createChannelRegistry(deps: Pick<AppDeps, 'db' | 'env' | 'log'>): ChannelRegistry {
  const { db, log } = deps;
  const key = parseSettingsKey(deps.env.SETTINGS_KEY);
  const fetch = channelFetch(deps.env);
  testerFetch = fetch;
  let providers: Map<Channel, ChannelProvider> | null = null;

  /** A sealed value that does not open (another SETTINGS_KEY) is no value: the provider or the webhook refuses. */
  function secretOf(integrationId: number, name: string, channel: Channel): string | null {
    try {
      return readSecret(db, key, integrationId, name);
    } catch (err) {
      log.warn({ channel, integration_id: integrationId, secret: name, err_class: classOf(err) }, 'channel secret unreadable');
      return null;
    }
  }

  function build(): Map<Channel, ChannelProvider> {
    const built = new Map<Channel, ChannelProvider>();
    const ids = db.prepare("SELECT id FROM integrations WHERE kind = 'channel' AND enabled = 1 ORDER BY id").pluck().all() as number[];
    for (const id of ids) {
      const view = getIntegration(db, id);
      const adapter = view && Object.hasOwn(ADAPTERS, view.provider) ? ADAPTERS[view.provider] : undefined;
      if (!view || !adapter || view.role !== adapter.channel || built.has(adapter.channel)) continue;
      const baseUrl = view.config.base_url;
      const from = view.config[adapter.from];
      if (typeof baseUrl !== 'string' || typeof from !== 'string') continue;
      const apiKey = secretOf(id, 'api_key', adapter.channel);
      built.set(adapter.channel, adapter.create({ integrationId: id, baseUrl, from, apiKey, fetch, log }));
    }
    return built;
  }

  const current = (): Map<Channel, ChannelProvider> => (providers ??= build());

  return {
    forChannel(channel) {
      return current().get(channel) ?? null;
    },
    reload() {
      providers = null;
    },
    webhookSecret(channel) {
      const provider = current().get(channel);
      return provider ? secretOf(provider.integrationId, 'webhook_secret', channel) : null;
    },
  };
}
