import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

/**
 * The wire contract of the mock SMS and email providers, shared by the mocks process (which plays the providers) and
 * the app's channel adapters (FD-15), so neither side keeps a private copy of a request, an event or the signature.
 */

export const E164 = z.string().regex(/^\+[1-9]\d{6,14}$/);
export const IsoTime = z.iso.datetime();

export const SmsSendRequest = z.object({ from: E164, to: E164, body: z.string().min(1).max(1600), client_ref: z.string().max(64).optional() });
export type SmsSendRequest = z.infer<typeof SmsSendRequest>;
export const SmsSendResponse = z.object({ id: z.string(), status: z.literal('queued') });
export type SmsSendResponse = z.infer<typeof SmsSendResponse>;

// A header value: a CR or LF in it would start another header (the text is the body, where line breaks belong).
const HeaderValue = z.string().regex(/^[^\r\n]*$/);

export const EmailSendRequest = z.object({
  from: z.email(),
  to: z.email(),
  subject: HeaderValue.min(1).max(200),
  text: z.string().min(1).max(20000),
  in_reply_to: HeaderValue.max(300).optional(),
  references: z.array(HeaderValue.max(300)).max(20).optional(),
  client_ref: z.string().max(64).optional(),
});
export type EmailSendRequest = z.infer<typeof EmailSendRequest>;
export const EmailSendResponse = z.object({ id: z.string(), message_id: z.string() });
export type EmailSendResponse = z.infer<typeof EmailSendResponse>;

export const MockWebhookEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('sms.inbound'), event_id: z.string(), id: z.string(), from: E164, to: E164, body: z.string(), received_at: IsoTime }),
  z.object({
    type: z.literal('sms.status'),
    event_id: z.string(),
    id: z.string(),
    status: z.enum(['sent', 'delivered', 'failed']),
    error_code: z.string().nullable(),
    at: IsoTime,
  }),
  z.object({
    type: z.literal('email.inbound'),
    event_id: z.string(),
    id: z.string(),
    message_id: z.string(),
    in_reply_to: z.string().nullable(),
    from: z.email(),
    to: z.email(),
    subject: z.string(),
    text: z.string(),
    received_at: IsoTime,
  }),
  z.object({ type: z.literal('email.status'), event_id: z.string(), id: z.string(), status: z.enum(['sent', 'delivered', 'bounced']), at: IsoTime }),
]);
export type MockWebhookEvent = z.infer<typeof MockWebhookEvent>;

export const MOCK_SIGNATURE_HEADER = 'x-mock-signature';
export const MOCK_TIMESTAMP_HEADER = 'x-mock-timestamp';

/** Hex HMAC-SHA256 of `${timestampMs}.${rawBody}`; the timestamp is signed so a captured body cannot be replayed later. */
export function signMockWebhook(secret: string, timestampMs: number, rawBody: string): string {
  return createHmac('sha256', secret).update(`${timestampMs}.${rawBody}`).digest('hex');
}

export type VerifyMockWebhookResult = { ok: true } | { ok: false; reason: 'missing' | 'stale' | 'bad_signature' };

/**
 * Checks the signature headers of a webhook against the exact bytes received. The signature is compared first, so
 * `stale` is only ever said about a message that was really signed with the secret.
 */
export function verifyMockWebhook(
  secret: string,
  headers: { signature?: string; timestamp?: string },
  rawBody: string,
  nowMs: number,
  toleranceMs = 300_000,
): VerifyMockWebhookResult {
  const { signature, timestamp } = headers;
  if (!signature || !timestamp) return { ok: false, reason: 'missing' };
  if (!/^\d{1,16}$/.test(timestamp)) return { ok: false, reason: 'bad_signature' };
  // One spelling per timestamp: `0${ts}` reads as the same number, so it would carry ts's signature under other text.
  if (/^0\d/.test(timestamp)) return { ok: false, reason: 'bad_signature' };
  const signedAt = Number(timestamp);
  // Hashing both sides first gives timingSafeEqual equal-length inputs whatever the caller sent, so a signature of
  // the wrong length (or one that is not hex) is a plain mismatch and never an exception.
  const given = createHash('sha256').update(signature).digest();
  const wanted = createHash('sha256').update(signMockWebhook(secret, signedAt, rawBody)).digest();
  if (!timingSafeEqual(given, wanted)) return { ok: false, reason: 'bad_signature' };
  if (Math.abs(nowMs - signedAt) > toleranceMs) return { ok: false, reason: 'stale' };
  return { ok: true };
}
