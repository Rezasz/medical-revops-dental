import { describe, expect, it } from 'vitest';
import { cancelReasonNote, fail, HINTS, NOT_BOOKABLE, TEXT_ON_FILE, TEXT_ON_FILE_SAY, textOnFile } from './texts.js';

describe('fixed texts', () => {
  it('each error code has one fixed English hint that says what to do next', () => {
    const codes = ['not_allowed', 'identity_required', 'needs_dob', 'locked', 'not_found', 'invalid', 'conflict', 'expired', 'unavailable', 'existing_record'];
    expect(Object.keys(HINTS).sort()).toEqual([...codes].sort());
    expect(new Set(Object.values(HINTS)).size).toBe(codes.length);
    for (const hint of Object.values(HINTS)) {
      expect(hint).toMatch(/^[A-Z][^{}]+\.$/);
      expect(hint.length).toBeGreaterThan(20);
    }
    expect(HINTS.conflict.toLowerCase()).toContain('just taken');
    expect(HINTS.existing_record.toLowerCase()).toContain('team member will follow up');
    expect(HINTS.existing_record.toLowerCase()).toContain('front office');
    expect(fail('locked')).toEqual({ ok: false, error: 'locked', hint: HINTS.locked });
  });

  it('the number-on-file text and its answer are the spec\'s words', () => {
    expect(TEXT_ON_FILE).toBe("This is {practice}'s virtual assistant. You asked about your visit — reply to this text and we'll help.");
    expect(textOnFile('Atlantic Dental')).toBe("This is Atlantic Dental's virtual assistant. You asked about your visit — reply to this text and we'll help.");
    expect(TEXT_ON_FILE_SAY).toBe("If that number is in our records, we've just texted it — reply there.");
    expect(cancelReasonNote('Out of town')).toBe('Cancellation reason from the patient: Out of town');
  });

  it('a free time Dentrix refuses for the patient has its own hint, never a taken time (PM consult 48)', () => {
    expect(NOT_BOOKABLE).toBe(
      'The practice system would not book this for this patient. Do not offer or book other times, do not say why, and never say a time was taken. Say a team member will follow up to help them book. The front office is told automatically, so do not hand off.',
    );
  });
});
