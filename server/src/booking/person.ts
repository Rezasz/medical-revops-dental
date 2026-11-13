// The person a hold is for, as the hold page and hold_slot both take them (FD-69): names of letters, spaces, ' and -;
// a real birth date for an age of 0 to 120 on the practice's today; a US mobile number. One reading for both, so the
// page and the chat never hold a person the other would refuse.

import { parsePhoneNumberFromString } from 'libphonenumber-js/max';
import { z } from 'zod';
import { PRACTICE_TIME_ZONE } from '../contracts.js';
import { LocalDate } from '../integrations/contracts/pms.js';
import { now as clockNow } from '../lib/clock.js';
import { localParts } from '../lib/time.js';
import { normalisePhone } from '../lib/phone.js';

export const PersonName = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[\p{L}][\p{L} '-]*$/u);

/** A real date in the past on the practice's calendar, for someone 0 to 120 years old. */
export const BirthDate = LocalDate.refine((d) => {
  const today = localParts(clockNow(), PRACTICE_TIME_ZONE).date;
  const oldest = `${String(Number(today.slice(0, 4)) - 120).padStart(4, '0')}${today.slice(4)}`;
  return d <= today && d >= oldest;
}, 'date of birth out of range');

/** A US number that can take a text, as E.164; a toll-free, premium or landline-only number is not one. */
export function usMobile(input: string): string | null {
  const e164 = normalisePhone(input);
  if (e164 === null) return null;
  const parsed = parsePhoneNumberFromString(e164);
  if (!parsed || parsed.country !== 'US') return null;
  const type = parsed.getType();
  return type === 'MOBILE' || type === 'FIXED_LINE_OR_MOBILE' ? e164 : null;
}

/** A refinement, not a transform, so a tool's JSON schema can carry it; the caller reads the E.164 with usMobile. */
export const MobilePhone = z
  .string()
  .max(32)
  .refine((s) => usMobile(s) !== null, 'not a US mobile number');

/** The number as the page shows it back: only its last four digits, "(•••) •••-0142". */
export const maskedPhone = (e164: string): string => `(•••) •••-${e164.slice(-4)}`;
