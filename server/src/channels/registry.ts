// The channel registry (spec §6.3): the app asks it for a channel's provider. One enabled channel integration holds
// each role (the integrations store's index); the providers are built from them on first ask and dropped on
// reload(), which the integrations routes call after any change to a channel. WhatsApp (FD-22) is offered only while
// the business session is linked. SMS is Twilio's (FD-154) or Infobip's (FD-155) when an enabled channel of either holds
// the role, else the mock's as before. Also the mock providers', Twilio's and Infobip's testers.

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
import type { ChannelProvider, VoiceControl } from './types.js';
import { createMockVoiceControl, createMockVoiceProvider } from './voice.js';
import { createSocialProvider } from './social.js';
import { createInfobipSmsProvider, testInfobipAccount } from './infobipSms.js';
import { createTwilioSmsProvider, testTwilioAccount } from './twilioSms.js';
import { createWebchatProvider } from './webchat.js';
import { createWhatsAppProvider } from './whatsapp.js';

export interface ChannelRegistry {
  /** null: no enabled channel holds the role */
  forChannel(channel: Channel): ChannelProvider | null;
  /** drop the providers; the next ask reads the store */
  reload(): void;
  /** The enabled channel's webhook secret, read when asked. Server-internal: never in a response or a log. */
  webhookSecret(channel: 'sms' | 'email' | 'voice'): string | null;
  /**
   * The enabled voice channel's call control (FD-64), or null with none. Optional so that a registry without voice
   * (a test's fake, the stub services) need not spell it; only `calls/` asks for it.
   */
  voiceControl?(): VoiceControl | null;
  /**
   * FD-154: the enabled SMS channel when Twilio holds it, for its webhooks; null otherwise. Optional, as the call control is:
   * a registry without Twilio need not spell it. No provider: the Auth Token is the webhooks' signing key, read when
   * asked, server-internal (never in a response or a log).
   */
  twilioSms?(): TwilioSmsAccount | null;
  /**
   * FD-155: the enabled SMS channel when Infobip holds it, for its webhooks; null otherwise. Optional, as Twilio's is. No
   * provider: the webhook secret is read when asked, server-internal (never in a response or a log).
   */
  infobipSms?(): InfobipSmsAccount | null;
}

/** What the Twilio webhooks read: the integration for the logs, the practice's number, and the signing key. */
export interface TwilioSmsAccount {
  integrationId: number;
  from: string;
  authToken(): string | null;
}

/** What the Infobip webhooks read: the integration for the logs, the practice's number, and the webhook secret. */
export interface InfobipSmsAccount {
  integrationId: number;
  from: string;
  webhookSecret(): string | null;
}

/** What an adapter builds a provider from: the integration's id and config, and its secrets read when asked. */
interface AdapterInput {
  integrationId: number;
  config: Record<string, unknown>;
  apiKey(): string | null;
  /** any of the integration's secrets, by name (Twilio's auth_token, Infobip's infobip_webhook_secret) */
  secret(name: string): string | null;
  fetch: FetchLike;
}

/** A mock channel over HTTP: its base URL and sender in the config, its API key sealed. */
function httpAdapter(channel: 'sms' | 'email' | 'voice', fromKey: string, create: (o: MockProviderOptions) => ChannelProvider, log: AppDeps['log']) {
  const options = (i: AdapterInput): MockProviderOptions | null => {
    const baseUrl = i.config.base_url;
    const from = i.config[fromKey];
    if (typeof baseUrl !== 'string' || typeof from !== 'string') return null;
    return { integrationId: i.integrationId, baseUrl, from, apiKey: i.apiKey(), fetch: i.fetch, log };
  };
  return {
    channel,
    options,
    create(i: AdapterInput): ChannelProvider | null {
      const o = options(i);
      return o === null ? null : create(o);
    },
  };
}

/** The voice channel's adapter: the provider, and its call control built from the same integration. */
function voiceAdapter(log: AppDeps['log']) {
  const http = httpAdapter('voice', 'from_number', createMockVoiceProvider, log);
  return {
    ...http,
    control(i: AdapterInput): VoiceControl | null {
      const o = http.options(i);
      return o === null ? null : createMockVoiceControl(o);
    },
  };
}

/** The channel providers this build has an adapter for, one entry per line, and the role each holds. */
function adapters(
  deps: ChannelRegistryDeps,
): Record<string, { channel: Channel; create(i: AdapterInput): ChannelProvider | null; control?(i: AdapterInput): VoiceControl | null }> {
  return {
    mock_sms: httpAdapter('sms', 'from_number', createMockSmsProvider, deps.log),
    mock_email: httpAdapter('email', 'from_address', createMockEmailProvider, deps.log),
    mock_voice: voiceAdapter(deps.log),
    // No URL, sender or key: the business session linked by QR is the account.
    whatsapp_business: { channel: 'whatsapp', create: (i) => createWhatsAppProvider(deps, i.integrationId) },
    // FD-67: local; the widget polls for the thread's messages.
    webchat: { channel: 'webchat', create: (i) => createWebchatProvider(i) },
    // FD-77: no URL or key here; the `social` connector is the account, read at send time.
    social_inbox: { channel: 'social', create: (i) => createSocialProvider(deps, i.integrationId) },
    // FD-154: real texts. The config is the store's, checked by its schema when written; read again here.
    twilio_sms: {
      channel: 'sms',
      create(i) {
        const { account_sid: accountSid, from_number: from, messaging_service_sid: service } = i.config;
        if (typeof accountSid !== 'string' || typeof from !== 'string') return null;
        return createTwilioSmsProvider({
          integrationId: i.integrationId,
          accountSid,
          authToken: i.secret('auth_token'),
          from,
          messagingServiceSid: typeof service === 'string' ? service : null,
          publicUrl: deps.env.PUBLIC_URL,
          fetch: i.fetch,
          log: deps.log,
        });
      },
    },
    // FD-155: real texts, Twilio's fallback. The base URL is checked again by the provider on every send.
    infobip_sms: {
      channel: 'sms',
      create(i) {
        const { base_url: baseUrl, from_number: from } = i.config;
        if (typeof baseUrl !== 'string' || typeof from !== 'string') return null;
        return createInfobipSmsProvider({
          integrationId: i.integrationId,
          baseUrl,
          apiKey: i.apiKey(),
          from,
          publicUrl: deps.env.PUBLIC_URL,
          fetch: i.fetch,
          log: deps.log,
        });
      },
    },
  };
}

/** FD-12's safe fetch with its allowlist (CONNECTOR_HOST_ALLOWLIST, and MOCKS_URL when the mocks are seeded). */
function channelFetch(env: Env | null): FetchLike {
  return createSafeFetch({ allowHosts: env ? connectorAllowHosts(env) : [], maxResponseBytes: MAX_RESPONSE_BYTES, timeoutMs: CHANNEL_SEND_TIMEOUT_MS });
}

/**
 * FD-155: Infobip's webhook secret has its own name, not `webhook_secret`: webhookSecret() hands that name to the mock
 * SMS webhook as its HMAC key, which must stay refused while a real provider holds SMS.
 */
const INFOBIP_WEBHOOK_SECRET = 'infobip_webhook_secret';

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
/** FD-154: GET /Accounts/{Sid}.json with the SID and Auth Token, read-only; never a send. */
export const twilioSmsTester: IntegrationTester = (view, secret, signal) =>
  testTwilioAccount(testerFetch ?? channelFetch(null), view.config.account_sid, secret('auth_token'), signal);
/** FD-155: GET /sms/3/logs?limit=1 on the account's host with the API key, read-only; never a send. */
export const infobipSmsTester: IntegrationTester = (view, secret, signal) =>
  testInfobipAccount(testerFetch ?? channelFetch(null), view.config.base_url, secret('api_key'), signal);

/** What the registry and its providers read; the WhatsApp services are read from deps when asked, never kept. */
// connectors is optional (FD-77): the app's registry passes it for the social provider; a test's registry may not.
export type ChannelRegistryDeps = Pick<AppDeps, 'db' | 'env' | 'log' | 'waSender' | 'waSessions'> & Partial<Pick<AppDeps, 'connectors'>>;

/**
 * Whether a channel is offered now, and by which integration: the narrowest read for a caller that only needs to know
 * (the setup checklist, FD-81). It answers an id, never the provider, so it cannot send.
 */
export function channelOffer(channels: ChannelRegistry, channel: Channel): { integrationId: number } | null {
  const provider = channels.forChannel(channel);
  return provider === null ? null : { integrationId: provider.integrationId };
}

export function createChannelRegistry(deps: ChannelRegistryDeps): ChannelRegistry {
  const { db, log } = deps;
  const key = parseSettingsKey(deps.env.SETTINGS_KEY);
  const fetch = channelFetch(deps.env);
  testerFetch = fetch;
  let providers: Map<Channel, ChannelProvider> | null = null;
  // Which provider key built each channel's provider, built and dropped with them (FD-154: is SMS Twilio's, or Infobip's).
  let providerKeys = new Map<Channel, string>();
  // The voice channel's call control, built with the providers and dropped with them.
  let voice: VoiceControl | null = null;

  /** A sealed value that does not open (another SETTINGS_KEY) is no value: the provider or the webhook refuses. */
  function secretOf(integrationId: number, name: string, channel: Channel): string | null {
    try {
      return readSecret(db, key, integrationId, name);
    } catch (err) {
      log.warn({ channel, integration_id: integrationId, secret: name, err_class: classOf(err) }, 'channel secret unreadable');
      return null;
    }
  }

  const byProvider = adapters(deps);

  function build(): Map<Channel, ChannelProvider> {
    const built = new Map<Channel, ChannelProvider>();
    voice = null;
    providerKeys = new Map();
    const ids = db.prepare("SELECT id FROM integrations WHERE kind = 'channel' AND enabled = 1 ORDER BY id").pluck().all() as number[];
    for (const id of ids) {
      const view = getIntegration(db, id);
      const adapter = view && Object.hasOwn(byProvider, view.provider) ? byProvider[view.provider] : undefined;
      if (!view || !adapter || view.role !== adapter.channel || built.has(adapter.channel)) continue;
      const channel = adapter.channel;
      const input: AdapterInput = {
        integrationId: id,
        config: view.config,
        apiKey: () => secretOf(id, 'api_key', channel),
        secret: (name) => secretOf(id, name, channel),
        fetch,
      };
      const provider = adapter.create(input);
      if (!provider) continue;
      built.set(channel, provider);
      providerKeys.set(channel, view.provider);
      if (channel === 'voice') voice = adapter.control?.(input) ?? null;
    }
    return built;
  }

  const current = (): Map<Channel, ChannelProvider> => (providers ??= build());

  /**
   * WhatsApp is offered only while its integration is still enabled and the business session is linked, checked on
   * every ask: the providers are cached until reload(), and a session drops or is unlinked without one.
   */
  function whatsappReady(integrationId: number): boolean {
    const enabled = db.prepare('SELECT enabled FROM integrations WHERE id = ?').pluck().get(integrationId) === 1;
    return enabled && deps.waSessions.status('business').status === 'linked';
  }

  return {
    forChannel(channel) {
      const provider = current().get(channel) ?? null;
      if (provider && channel === 'whatsapp' && !whatsappReady(provider.integrationId)) return null;
      return provider;
    },
    reload() {
      providers = null;
    },
    webhookSecret(channel) {
      const provider = current().get(channel);
      return provider ? secretOf(provider.integrationId, 'webhook_secret', channel) : null;
    },
    voiceControl() {
      return current().has('voice') ? voice : null;
    },
    twilioSms() {
      const sms = current().get('sms');
      if (!sms || providerKeys.get('sms') !== 'twilio_sms') return null;
      const { integrationId, from } = sms;
      return { integrationId, from, authToken: () => secretOf(integrationId, 'auth_token', 'sms') };
    },
    infobipSms() {
      const sms = current().get('sms');
      if (!sms || providerKeys.get('sms') !== 'infobip_sms') return null;
      const { integrationId, from } = sms;
      return { integrationId, from, webhookSecret: () => secretOf(integrationId, INFOBIP_WEBHOOK_SECRET, 'sms') };
    },
  };
}
