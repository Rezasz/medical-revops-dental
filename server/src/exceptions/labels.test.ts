import { describe, expect, it } from 'vitest';
import { actionWords, checkWord, outcomeWords, reasonLabel, scheduleWords, shortDate } from './labels.js';

describe('exception labels', () => {
  it('reasons read as the person at the desk would say them', () => {
    expect(reasonLabel('inactive')).toBe('Coverage inactive');
    expect(reasonLabel('no_subscriber')).toBe('Subscriber not found');
    expect(reasonLabel('payer_unavailable')).toBe("Payer didn't answer");
    expect(reasonLabel('frequency_D1110', { until: '2027-03-04' })).toBe('Cleaning (D1110) not covered until Mar 4');
    expect(reasonLabel('frequency_D0330', {})).toBe('Panoramic x-ray (D0330) limit reached');
    expect(reasonLabel('frequency_D9999', { until: '2027-01-01' })).toBe('D9999 not covered until Jan 1');
    // a code this build does not know reads as words, never as a raw key
    expect(reasonLabel('missing_form_x')).toBe('Missing form x');
  });

  it('dates, actions, outcomes and checks', () => {
    expect(shortDate('2026-12-25')).toBe('Dec 25');
    expect(shortDate('not a date')).toBe('not a date');
    expect(actionWords('mark_verified')).toBe('Marked verified');
    expect(actionWords('self_pay')).toBe('Marked self-pay');
    expect(actionWords('recheck')).toBe('Rechecked');
    expect(actionWords('send_it')).toBe('Send it');
    expect(outcomeWords('rechecked_ok')).toBe('Verified on recheck');
    expect(outcomeWords('visit_cancelled')).toBe('Visit cancelled');
    expect(checkWord('eligibility')).toBe('Eligibility');
    expect(checkWord('ahcccs_prior_auth')).toBe('Ahcccs prior auth');
  });

  it("FD-57's outcomes have their own words, never the sentence fallback", () => {
    const words: Record<string, string> = {
      signed_in_dentrix: 'Signed in Dentrix',
      still_listed: 'Still unsigned in Dentrix',
      sent_email: 'Sent by email',
      sent_fax: 'Sent by fax',
      sent_portal: 'Sent through the portal',
      sent_in_person: 'Handed over in person',
      approve_failed: 'Approval failed',
    };
    for (const [code, text] of Object.entries(words)) {
      expect(outcomeWords(code), code).toBe(text);
      // The fallback would have said this instead.
      expect(outcomeWords(code), code).not.toBe(code.charAt(0).toUpperCase() + code.slice(1).replace(/_/g, ' '));
    }
    // An outcome this build does not know still reads as words.
    expect(outcomeWords('sent_pigeon')).toBe('Sent pigeon');
  });

  it('a schedule in words', () => {
    expect(scheduleWords([{ kind: 'open_hours', every_minutes: 15 }])).toBe('Every 15 minutes while the office is open');
    expect(scheduleWords([{ kind: 'nightly', at: '19:00' }, { kind: 'every', every_minutes: 60 }])).toBe('Nightly at 19:00 · Every 60 minutes');
    expect(scheduleWords([])).toBe('');
  });
});
