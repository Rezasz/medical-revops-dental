// Lead forms' fields (FD-69, spec §6.9 "Booking & forms"), pure: what a form may ask, how a submission's values are
// read, and how a form's first text is checked. A form asks only for FORM_FIELDS; a value for any other field, or for a
// field the form does not ask, is dropped. A phone or an email is required, and a phone needs the consent box: the
// person agrees to texts about this request. The values go into the conversation's note only, never a log.

import { z } from 'zod';
import { detectOutbound } from '../assistant/guardrails/detect.js';
import { FORM_FIELDS, type FormField } from '../contracts.js';
import { usMobile } from '../booking/person.js';
import { fillTemplate } from '../lib/template.js';
import { readablePhone } from '../lib/phone.js';

export const MAX_FORMS = 10;
export const MESSAGE_MAX = 300;
export const FIRST_TEXT_MAX = 320;
export const MESSAGE_HINT = "Please don't include medical details";
export const FORM_KEY = /^[a-z0-9][a-z0-9_-]{0,39}$/;

export const FIELD_LABELS: Readonly<Record<FormField, string>> = {
  first_name: 'First name',
  last_name: 'Last name',
  phone: 'Mobile phone',
  email: 'Email',
  message: 'Message',
  insurance_carrier: 'Insurance carrier',
  preferred_time: 'Preferred time',
  new_patient: 'New patient',
};

export type FieldSpec = { field: FormField; required: boolean };

/** The consent line beside a phone field (the box must be ticked for a phone to be taken). */
export const consentText = (practice: string): string =>
  `I agree to texts from ${practice} about my request. Msg & data rates may apply. Reply STOP to opt out.`;

/** A form's field list as staff set it: each field once, from FORM_FIELDS, and a phone or an email among them. */
export const FieldList = z
  .array(z.strictObject({ field: z.enum(FORM_FIELDS), required: z.boolean() }))
  .min(1)
  .max(FORM_FIELDS.length)
  .refine((l) => new Set(l.map((f) => f.field)).size === l.length, 'each field once')
  .refine((l) => l.some((f) => f.field === 'phone' || f.field === 'email'), 'a phone or an email field');

const NAME = /^[\p{L}][\p{L} '-]{0,39}$/u;
const EMAIL = z.email().max(254);
// Printable text and line breaks only.
const PLAIN = /^[^\p{Cc}]*$/u;

/** One field's value, read; null when it is not a value that field takes. */
function readValue(field: FormField, raw: string): string | null {
  const v = field === 'message' ? raw.replace(/\r\n?/g, '\n').trim() : raw.trim();
  if (v === '') return '';
  switch (field) {
    case 'first_name':
    case 'last_name':
      return NAME.test(v) ? v : null;
    case 'phone':
      return usMobile(v);
    case 'email':
      return EMAIL.safeParse(v).success ? v.toLowerCase() : null;
    case 'message':
      return v.length <= MESSAGE_MAX && PLAIN.test(v.replace(/\n/g, ' ')) ? v : null;
    case 'insurance_carrier':
      return v.length <= 60 && PLAIN.test(v) ? v : null;
    case 'preferred_time':
      return v === 'morning' || v === 'afternoon' || v === 'any' ? v : null;
    case 'new_patient':
      return v === 'yes' || v === 'no' ? v : null;
  }
}

export type Values = Partial<Record<FormField, string>>;
export type ReadResult = { ok: true; values: Values } | { ok: false; code: 'invalid' | 'consent'; fields: string[] };

/**
 * A submission's values for this form's fields only; anything else in the input is dropped. Faults name the field
 * keys, never a value.
 */
export function readSubmission(fields: readonly FieldSpec[], input: Record<string, unknown>, consent: boolean): ReadResult {
  const values: Values = {};
  const bad: string[] = [];
  for (const { field, required } of fields) {
    const raw = input[field];
    if (raw === undefined || raw === null || raw === '') {
      if (required) bad.push(field);
      continue;
    }
    const v = typeof raw === 'string' ? readValue(field, raw) : null;
    if (v === null || (v === '' && required)) bad.push(field);
    else if (v !== '') values[field] = v;
  }
  if (bad.length > 0) return { ok: false, code: 'invalid', fields: bad };
  if (values.phone === undefined && values.email === undefined) return { ok: false, code: 'invalid', fields: ['phone', 'email'] };
  if (values.phone !== undefined && !consent) return { ok: false, code: 'consent', fields: ['consent'] };
  return { ok: true, values };
}

/** How the submission is listed for staff: "Maria G.", never a number or an email. */
export function displayName(v: Values): string {
  const first = v.first_name?.trim();
  const last = v.last_name?.trim();
  if (first && last) return `${first} ${last.slice(0, 1).toUpperCase()}.`;
  return first || (last ? `${last.slice(0, 1).toUpperCase()}.` : 'Website visitor');
}

/** The conversation's private note: the form's name, then each value given, labelled. */
export function noteBody(formName: string, fields: readonly FieldSpec[], v: Values): string {
  const lines = fields.flatMap(({ field }) => {
    const value = v[field];
    if (value === undefined) return [];
    return [`${FIELD_LABELS[field]}: ${field === 'phone' ? readablePhone(value) : value}`];
  });
  return [`Website form · ${formName}`, ...lines].join('\n');
}

const PLACEHOLDER = /\{([^}]*)\}/g;
const ALLOWED = new Set(['first_name', 'practice']);

/** A first text's faults: its length, an unknown placeholder, no STOP, or the outbound detector's hit keys. */
export function firstTextFaults(text: string, o: { humanName: string; practice: string }): { fields: string[]; hits: string[] } {
  const fields: string[] = [];
  const t = text.trim();
  if (t.length < 1 || t.length > FIRST_TEXT_MAX) fields.push('first_text');
  for (const m of t.matchAll(PLACEHOLDER)) if (!ALLOWED.has(m[1] ?? '')) fields.push('first_text');
  if (!/\bSTOP\b/.test(t)) fields.push('first_text');
  const sample = fillTemplate(t, { first_name: 'Maria', practice: o.practice });
  const hits = [...new Set(detectOutbound(sample, { humanName: o.humanName }).map((h) => h.key))];
  return { fields: [...new Set(fields)], hits };
}
