import { parsePhoneNumberFromString } from 'libphonenumber-js/max';

// The install is a US practice: a number without a country code is a US number.
const DEFAULT_REGION = 'US';

/**
 * Normalises a phone number to E.164. Numbers without a country code are read as US
 * ((602) 555-0142 → +16025550142). Accepts 00-prefixed international numbers and eleven or more bare
 * digits that start with a country code (16025550142, 971501234567). Returns null when the number is not valid.
 */
export function normalisePhone(input: string | null | undefined): string | null {
  if (!input) return null;
  let raw = input.trim().replace(/[\s().-]/g, '');
  if (!raw) return null;
  if (raw.startsWith('00')) raw = `+${raw.slice(2)}`;
  if (raw.startsWith('+')) return e164Or(parsePhoneNumberFromString(raw));
  if (/^[1-9]\d{9,}$/.test(raw)) {
    // Ten bare digits are a national US number or nothing: a person typing 4930123456 must not silently
    // become a German number (and 6025550142 is not "+60 25550142"). Callers with machine digits (a WhatsApp
    // jid) pass them with a leading "+" themselves.
    if (raw.length === 10) return e164Or(parsePhoneNumberFromString(raw, DEFAULT_REGION));
    // Eleven or more: the digits already carry a country code (16025550142, 971501234567).
    return e164Or(parsePhoneNumberFromString(`+${raw}`));
  }
  return e164Or(parsePhoneNumberFromString(raw, DEFAULT_REGION));
}

function e164Or(parsed: ReturnType<typeof parsePhoneNumberFromString>): string | null {
  return parsed && parsed.isValid() ? parsed.number : null;
}

/**
 * Like normalisePhone, but a number the phone library does not know (a new range, a short
 * line) is kept as + and its digits. For numbers the admin sets, not for lead data.
 */
export function anyPhone(input: string | null | undefined): string | null {
  const known = normalisePhone(input);
  if (known || !input) return known;
  const raw = input.trim().replace(/[\s().-]/g, '');
  const prefixed = raw.startsWith('+') || raw.startsWith('00');
  // Ten bare digits are a US number or nothing, as in normalisePhone; there is no country code to keep.
  if (!prefixed && raw.length === 10) return null;
  const digits = raw.startsWith('+') ? raw.slice(1) : raw.startsWith('00') ? raw.slice(2) : raw;
  // A leading 0 left here is a local number with no country code to keep.
  return /^[1-9]\d{6,14}$/.test(digits) ? `+${digits}` : null;
}

/** Digits only, as WhatsApp uses in jids and wa.me links. */
export function phoneDigits(e164: string): string {
  return e164.replace(/\D/g, '');
}

export function waLink(e164: string): string {
  return `https://wa.me/${phoneDigits(e164)}`;
}

/** The practice's phone as a patient reads it: (602) 555-0100 at home, +44 20 … abroad; what does not parse comes back as it was. */
export function readablePhone(e164: string): string {
  const parsed = parsePhoneNumberFromString(e164);
  if (!parsed) return e164;
  return parsed.countryCallingCode === '1' ? parsed.formatNational() : parsed.formatInternational();
}
