// Infobip's webhook authentication (FD-155). Infobip does not sign a forwarded text the way Twilio does: a notification
// profile carries an authentication setting, Basic (a username and password on every request) or HMAC (the raw body
// signed with a secret key, in X-Hub-Signature). Both are accepted, each keyed by the integration's webhook secret,
// which the admin generates and also enters on Infobip's side. Infobip's documentation names the HMAC header and that
// the raw body is signed, but not the digest's encoding, so hex and base64 are both accepted, with or without a
// "sha256=" prefix, for HMAC_SHA_256 only. Every comparison is constant-time and every form is tried, so the time does
// not say which one matched. Pure: nothing here logs or throws a value.

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export const INFOBIP_SIGNATURE_HEADER = 'x-hub-signature';
/** Below this the secret is too easy to guess at the webhook's rate limit; such a secret authenticates nothing. */
export const INFOBIP_WEBHOOK_SECRET_MIN = 16;

/** Equal in constant time whatever the lengths: both sides are hashed first, so only equal values match. */
function same(a: string, b: string): boolean {
  const da = createHash('sha256').update(a, 'utf8').digest();
  const db = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(da, db);
}

/** The password of a Basic Authorization header, or null; the username is not checked (it holds no entropy). */
function basicPassword(authorization: string | undefined): string | null {
  const m = /^Basic\s+([A-Za-z0-9+/=]+)\s*$/i.exec(authorization ?? '');
  if (!m) return null;
  const decoded = Buffer.from(m[1] ?? '', 'base64').toString('utf8');
  const colon = decoded.indexOf(':');
  return colon < 0 ? null : decoded.slice(colon + 1);
}

export interface InfobipAuthHeaders {
  authorization: string | undefined;
  signature: string | undefined;
}

/** True only when the request carries the webhook secret as its Basic password, or the body's HMAC-SHA256 under it. */
export function verifyInfobipRequest(secret: string | null, headers: InfobipAuthHeaders, rawBody: Buffer): boolean {
  if (!secret || secret.length < INFOBIP_WEBHOOK_SECRET_MIN) return false;
  let ok = false;
  const password = basicPassword(headers.authorization);
  if (password !== null && same(password, secret)) ok = true;
  if (headers.signature) {
    const given = headers.signature.trim().replace(/^sha256=/i, '');
    const mac = createHmac('sha256', secret).update(rawBody).digest();
    // Hex is compared case-blind; base64 as given.
    if (same(given.toLowerCase(), mac.toString('hex'))) ok = true;
    if (same(given, mac.toString('base64'))) ok = true;
  }
  return ok;
}
