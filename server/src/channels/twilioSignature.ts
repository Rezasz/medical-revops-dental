// Twilio's request signature (FD-154): X-Twilio-Signature is the base64 HMAC-SHA1, keyed by the account's Auth Token,
// over the full URL Twilio requested followed by each POST parameter's name and value, sorted by name. Pure: the
// webhook passes the public URL and the parsed form. Nothing here logs or throws a value.

import { createHmac, timingSafeEqual } from 'node:crypto';

export const TWILIO_SIGNATURE_HEADER = 'x-twilio-signature';

/** The parameters in signing order: by name, then by value for a repeated name. */
function signingText(url: string, params: readonly (readonly [string, string])[]): string {
  const sorted = [...params].sort(([a, av], [b, bv]) => (a < b ? -1 : a > b ? 1 : av < bv ? -1 : av > bv ? 1 : 0));
  return url + sorted.map(([name, value]) => name + value).join('');
}

export function twilioSignature(authToken: string, url: string, params: readonly (readonly [string, string])[]): string {
  return createHmac('sha1', authToken).update(signingText(url, params), 'utf8').digest('base64');
}

/**
 * The URL as given, and with the https default port added or dropped: Twilio signs the URL as configured on the
 * number, which may or may not spell :443, and its own validators try both.
 */
function urlForms(url: string): string[] {
  const m = /^https:\/\/([^/:?#]+)(?::443)?([/?#].*)?$/.exec(url);
  if (!m) return [url];
  const host = m[1] ?? '';
  const tail = m[2] ?? '';
  return [...new Set([url, `https://${host}${tail}`, `https://${host}:443${tail}`])];
}

/** Constant-time: true only when the header is the signature of this URL (either port form) and these parameters. */
export function verifyTwilioSignature(
  authToken: string,
  header: string | undefined,
  url: string,
  params: readonly (readonly [string, string])[],
): boolean {
  if (!authToken || !header) return false;
  const given = Buffer.from(header, 'utf8');
  let ok = false;
  for (const form of urlForms(url)) {
    const expected = Buffer.from(twilioSignature(authToken, form, params), 'utf8');
    // Every form is compared, so the time does not say which one matched.
    if (expected.length === given.length && timingSafeEqual(expected, given)) ok = true;
  }
  return ok;
}
