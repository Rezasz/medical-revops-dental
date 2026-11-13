import { describe, expect, it } from 'vitest';
import { DIRECTION_OPTIONS, LOG_CALL_LABELS, LOG_CALL_MESSAGES, logCallErrorText, newClientRef, OUTCOME_OPTIONS, practiceInstant, toInput, validate, defaultForm, minutesOf, type LogCallForm } from './logCall-model';

// The Log a call dialog's pure rules. Practice time is Phoenix (UTC-7 all year); the instants are written out as literals.
const NOW = Date.parse('2026-11-10T17:30:30.000Z'); // 10:30:30 practice time
const MIN = 60_000;
const PATIENT = { id: 'pat_x_1', name: 'Wren Testperson' };
const form = (o: Partial<LogCallForm> = {}): LogCallForm => ({ ...defaultForm(NOW, PATIENT), ...o });

describe('the Log a call model', () => {
  it('default times and validation messages', () => {
    // Five minutes ago, to the minute, in practice time; five minutes long, so it ends by now.
    expect(defaultForm(NOW)).toEqual({ patient: null, direction: 'inbound', date: '2026-11-10', time: '10:25', minutes: '5', outcome: 'answered', note: '' });
    expect(defaultForm(NOW, PATIENT).patient).toEqual(PATIENT);
    // Just after midnight practice time it is still yesterday's date.
    expect(defaultForm(Date.parse('2026-11-11T07:02:10.000Z'))).toMatchObject({ date: '2026-11-10', time: '23:57' });
    // The default form passes once a patient is picked, at the second it opens and a minute later.
    expect(validate(defaultForm(NOW, PATIENT), NOW)).toEqual({});
    expect(validate(defaultForm(NOW, PATIENT), NOW + MIN)).toEqual({});
    expect(validate(defaultForm(NOW), NOW)).toEqual({ patient: 'Choose the patient.' });

    expect(validate(form({ date: '', time: '' }), NOW)).toEqual({ when: 'Enter the date and time of the call.' });
    expect(validate(form({ date: '2026-02-30' }), NOW)).toEqual({ when: 'Enter the date and time of the call.' });
    // Seven days before 10:30:30 is 10:30:30 on the 3rd: 10:31 is within it, 10:30 is not.
    expect(validate(form({ date: '2026-11-03', time: '10:31' }), NOW)).toEqual({});
    expect(validate(form({ date: '2026-11-03', time: '10:30' }), NOW)).toEqual({ when: 'Calls can be logged for the last 7 days only.' });
    // Ending after now: started 10:28, five minutes long; and in the future.
    expect(validate(form({ time: '10:28' }), NOW)).toEqual({ when: 'The call must have ended by now. Move it earlier or shorten it.' });
    expect(validate(form({ time: '10:30', minutes: '1' }), NOW)).toEqual({ when: 'The call must have ended by now. Move it earlier or shorten it.' });
    expect(validate(form({ date: '2026-11-11' }), NOW)).toEqual({ when: 'The call must have ended by now. Move it earlier or shorten it.' });
    expect(validate(form({ time: '10:25', minutes: '5' }), NOW)).toEqual({});

    for (const bad of ['', '0', '121', '2.5', '-3', 'abc', '1e1', '1000']) {
      expect(validate(form({ minutes: bad }), NOW), bad).toEqual({ minutes: 'Minutes must be a whole number from 1 to 120.' });
    }
    expect(validate(form({ minutes: '120', time: '08:30' }), NOW)).toEqual({});
    expect(validate(form({ minutes: ' 7 ', time: '10:20' }), NOW)).toEqual({});
    expect(validate(form({ note: 'x'.repeat(500) }), NOW)).toEqual({});
    expect(validate(form({ note: 'x'.repeat(501) }), NOW)).toEqual({ note: 'The note is 500 characters at most.' });
    // Several at once, each named.
    expect(Object.keys(validate(form({ patient: null, minutes: '0', note: 'x'.repeat(501) }), NOW)).sort()).toEqual(['minutes', 'note', 'patient']);
  });

  it('the labels, the outcomes and the server refusals read as words', () => {
    expect(LOG_CALL_LABELS).toEqual({
      open: 'Log a call',
      title: 'Log a call',
      patient: 'Patient',
      patientSearch: 'Search patients by name or phone',
      patientPlaceholder: 'Search name or phone',
      patientChange: 'Change',
      noMatch: 'No patients match.',
      direction: 'Direction',
      when: 'When',
      date: 'Date',
      time: 'Time',
      whenHint: 'Practice time (Arizona)',
      minutes: 'Minutes',
      outcome: 'Outcome',
      note: 'Note',
      noteHint: 'Optional. Stays on the patient’s thread, for staff only.',
      submit: 'Log call',
      cancel: 'Cancel',
      logged: 'Call logged',
    });
    expect(DIRECTION_OPTIONS).toEqual([
      { value: 'inbound', label: 'In' },
      { value: 'outbound', label: 'Out' },
    ]);
    // Every outcome the server accepts is offered, once.
    expect(OUTCOME_OPTIONS).toEqual([
      { value: 'answered', label: 'Spoke with the patient' },
      { value: 'booked', label: 'Booked a visit' },
      { value: 'rescheduled', label: 'Moved a visit' },
      { value: 'voicemail', label: 'Voicemail' },
      { value: 'no_answer', label: 'No answer' },
    ]);
    expect(LOG_CALL_MESSAGES).toEqual({
      patient: 'Choose the patient.',
      when: 'Enter the date and time of the call.',
      old: 'Calls can be logged for the last 7 days only.',
      future: 'The call must have ended by now. Move it earlier or shorten it.',
      minutes: 'Minutes must be a whole number from 1 to 120.',
      note: 'The note is 500 characters at most.',
    });
    expect(logCallErrorText('not_found')).toBe('That patient is not on file.');
    expect(logCallErrorText('no_phone')).toBe('That patient has no phone number on file, so the call has no thread to sit on.');
    expect(logCallErrorText('invalid_time')).toBe('That time is not allowed. Pick a call from the last 7 days that has already ended.');
    expect(logCallErrorText('invalid_request')).toBe('Check the fields and try again.');
    expect(logCallErrorText('forbidden')).toBe('Only staff can log calls.');
    expect(logCallErrorText('unauthorized')).toBe('Sign in again to log a call.');
    expect(logCallErrorText('network')).toBe('The call could not be logged. Try again.');
    expect(logCallErrorText('toString')).toBe('The call could not be logged. Try again.');
  });

  it('the request carries the practice time as an instant, the whole minutes and a trimmed note', () => {
    const ref = '3f0c6a52-8d4e-4b57-9f0a-0b1c2d3e4f50';
    expect(practiceInstant('2026-11-10', '10:25')).toBe(Date.parse('2026-11-10T17:25:00.000Z'));
    expect(practiceInstant('2026-11-10', '24:00')).toBeNull();
    expect(practiceInstant('10/11/2026', '10:25')).toBeNull();
    expect(minutesOf(' 12 ')).toBe(12);
    expect(minutesOf('1.5')).toBeNull();
    expect(toInput(form({ direction: 'outbound', outcome: 'voicemail', minutes: ' 3 ', note: '  Left word.  ' }), ref, NOW)).toEqual({
      patient_id: 'pat_x_1',
      direction: 'outbound',
      started_at: '2026-11-10T17:25:00.000Z',
      duration_min: 3,
      outcome: 'voicemail',
      note: 'Left word.',
      client_ref: ref,
    });
    expect(toInput(form({ minutes: '0' }), ref, NOW)).toBeNull();
    expect(toInput(defaultForm(NOW), ref, NOW)).toBeNull();
    expect(newClientRef()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(newClientRef()).not.toBe(newClientRef());
  });
});
