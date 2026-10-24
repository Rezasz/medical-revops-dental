import { parsePhoneNumberFromString } from 'libphonenumber-js/max';

/**
 * Normalises a phone number to E.164. Numbers without a country code are read as UAE
 * (050 123 4567 → +971501234567). Accepts 00-prefixed international numbers and
 * WhatsApp jids' user part (971501234567). Returns null when the number is not valid.
 */
export function normalisePhone(input: string | null | undefined): string | null {
  if (!input) return null;
  let raw = input.trim().replace(/[\s().-]/g, '');
  if (!raw) return null;
  if (raw.startsWith('00')) raw = `+${raw.slice(2)}`;
  // Bare digits that already carry a country code (jids, portal exports) unless they look local.
  if (/^\d+$/.test(raw) && !raw.startsWith('0') && raw.length > 9) raw = `+${raw}`;
  const parsed = raw.startsWith('+') ? parsePhoneNumberFromString(raw) : parsePhoneNumberFromString(raw, 'AE');
  if (!parsed || !parsed.isValid()) return null;
  return parsed.number;
}

/** Digits only, as WhatsApp uses in jids and wa.me links. */
export function phoneDigits(e164: string): string {
  return e164.replace(/\D/g, '');
}

export function waLink(e164: string): string {
  return `https://wa.me/${phoneDigits(e164)}`;
}
