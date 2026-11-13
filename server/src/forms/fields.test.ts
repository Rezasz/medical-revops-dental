import { describe, expect, it } from 'vitest';
import { consentText, displayName, FieldList, firstTextFaults, noteBody, readSubmission, type FieldSpec } from './fields.js';

const FORM: FieldSpec[] = [
  { field: 'first_name', required: true },
  { field: 'last_name', required: false },
  { field: 'phone', required: false },
  { field: 'email', required: false },
  { field: 'message', required: false },
  { field: 'preferred_time', required: false },
];
const O = { humanName: 'Dana', practice: 'Harbor Dental' };

describe('form fields', () => {
  it("a submission keeps only its form's fields, each by its rule, and needs a phone or an email", () => {
    const read = readSubmission(FORM, { first_name: ' Maria ', last_name: "O'Neil-Ruiz", phone: '(602) 555-0142', insurance_carrier: 'Delta', new_patient: 'yes', extra: 'x' }, true);
    expect(read).toEqual({ ok: true, values: { first_name: 'Maria', last_name: "O'Neil-Ruiz", phone: '+16025550142' } });
    // A phone without the consent box is refused; an email alone needs none.
    expect(readSubmission(FORM, { first_name: 'Maria', phone: '6025550142' }, false)).toEqual({ ok: false, code: 'consent', fields: ['consent'] });
    expect(readSubmission(FORM, { first_name: 'Maria', email: 'Maria.G@Example.com' }, false)).toEqual({ ok: true, values: { first_name: 'Maria', email: 'maria.g@example.com' } });
    expect(readSubmission(FORM, { first_name: 'Maria' }, true)).toEqual({ ok: false, code: 'invalid', fields: ['phone', 'email'] });
    // Each value's rule; a fault names the field, never the value.
    expect(readSubmission(FORM, { email: 'a@example.com' }, true)).toEqual({ ok: false, code: 'invalid', fields: ['first_name'] });
    const bad = readSubmission(
      FORM,
      { first_name: '<b>', last_name: 'x'.repeat(41), phone: '+44 20 7946 0958', email: 'not-an-email', message: 'm'.repeat(301), preferred_time: 'evening' },
      true,
    );
    expect(bad).toEqual({ ok: false, code: 'invalid', fields: ['first_name', 'last_name', 'phone', 'email', 'message', 'preferred_time'] });
    expect(readSubmission(FORM, { first_name: 'Maria', email: 'a@example.com', message: 'm'.repeat(300) }, true).ok).toBe(true);
    expect(readSubmission([{ field: 'new_patient', required: true }, { field: 'email', required: true }], { new_patient: 'maybe', email: 'a@example.com' }, true)).toMatchObject({ fields: ['new_patient'] });
  });

  it('a form lists each field once and asks for a phone or an email', () => {
    expect(FieldList.safeParse([{ field: 'first_name', required: true }, { field: 'email', required: true }]).success).toBe(true);
    expect(FieldList.safeParse([{ field: 'first_name', required: true }]).success).toBe(false);
    expect(FieldList.safeParse([{ field: 'email', required: true }, { field: 'email', required: false }]).success).toBe(false);
    expect(FieldList.safeParse([{ field: 'date_of_birth', required: true }, { field: 'email', required: true }]).success).toBe(false);
  });

  it('a first text needs STOP and known placeholders, at most 320 characters, and no detector hit', () => {
    expect(firstTextFaults('Hi {first_name}, thanks for reaching out to {practice}. Reply STOP to opt out.', O)).toEqual({ fields: [], hits: [] });
    expect(firstTextFaults('Hi {first_name}, thanks for reaching out.', O).fields).toEqual(['first_text']);
    expect(firstTextFaults('Hi {last_name}, reply STOP to opt out.', O).fields).toEqual(['first_text']);
    expect(firstTextFaults(`${'x'.repeat(310)} Reply STOP.`, O).fields).toEqual(['first_text']);
    expect(firstTextFaults('Hi {first_name}! New patient exams are $49 this month. Reply STOP to opt out.', O).hits).toContain('amount');
  });

  it('the listing name, the note and the consent line', () => {
    expect(displayName({ first_name: 'Maria', last_name: 'garcia' })).toBe('Maria G.');
    expect(displayName({ first_name: 'Maria' })).toBe('Maria');
    expect(displayName({ email: 'a@example.com' })).toBe('Website visitor');
    expect(noteBody('Contact us', FORM, { first_name: 'Maria', phone: '+16025550142', message: 'Do you see kids?' })).toBe(
      'Website form · Contact us\nFirst name: Maria\nMobile phone: (602) 555-0142\nMessage: Do you see kids?',
    );
    expect(consentText('Harbor Dental')).toBe('I agree to texts from Harbor Dental about my request. Msg & data rates may apply. Reply STOP to opt out.');
  });
});
