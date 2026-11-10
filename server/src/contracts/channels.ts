// Channels (spec §6.3): the wire shapes of the signed provider webhooks. No API routes of their own: the webhooks live
// outside /api (their signature is their only authentication), and the integrations routes change channels.

/** How a channel provider's send failed; the code is the whole message. */
export const CHANNEL_ERROR_CODES = ['unauthorized', 'invalid_request', 'unavailable', 'timeout', 'blocked'] as const;
export type ChannelErrorCode = (typeof CHANNEL_ERROR_CODES)[number];

/** Why a correctly signed inbound message was not recorded. */
export type InboundDropReason = 'invalid_address' | 'unknown_recipient' | 'own_address';

/** The webhook paths of the mock providers, by channel. */
export const MOCK_WEBHOOK_PATHS = { sms: '/webhooks/sms/mock', email: '/webhooks/email/mock' } as const;

/**
 * A webhook's 200 answer: `duplicate` for an event (or inbound message) already handled, `unknown` for a status about
 * a message the app never sent, `dropped` for an inbound message it will not record. The provider stops retrying.
 */
export interface WebhookAnswer {
  ok: true;
  duplicate?: true;
  unknown?: true;
  dropped?: InboundDropReason;
}

export interface ChannelsApi {}

export const CHANNELS_ROUTES = [] as const satisfies readonly (keyof ChannelsApi)[];
