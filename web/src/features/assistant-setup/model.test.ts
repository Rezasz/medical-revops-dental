import type { PersonaInput, PracticeProfile, SetupCheckView, Weekday } from '@contracts';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../../lib/api';
import { fieldLabel, fixLink, hoursErrors, isPastDate, moveItem, personaErrors, QUARTER_HOURS, refusalFor, scoreTone, SECTION_TITLES, serverFieldErrors, toE164 } from './model';
import { refusal } from './PersonaForm';

// Fixture values only: the server's own limits are tested on the server, these are the page's copy of them.
const view = (over: Partial<SetupCheckView> = {}): SetupCheckView => ({
  id: 'scenarios',
  label: 'Scenarios on',
  done: false,
  detail: '0 auto · 0 draft · 0 human',
  weight: 10,
  fix: { path: '/assistant/scenarios', label: 'Assistant → Scenarios' },
  ...over,
});

const persona = (over: Partial<PersonaInput> = {}): PersonaInput => ({
  name: 'Cedar Dental virtual assistant',
  job: 'Booking and questions.',
  guidelines: ['Short and plain.'],
  human_name: 'Rowan',
  greetings: {
    text: "Hi, this is Cedar's virtual assistant.",
    chat: "Hi! I'm Cedar's virtual assistant.",
    after_hours: 'We are closed right now.',
  },
  ...over,
});
const greetings = (over: Partial<PersonaInput['greetings']>): PersonaInput['greetings'] => ({ ...persona().greetings, ...over });
const SAY = 'virtual assistant ';
const exactly = (n: number, lead = ''): string => lead + 'a'.repeat(n - lead.length);

describe('a fix link shows only when its route exists', () => {
  it('needs a route pattern that matches the path without its hash', () => {
    const scenarios = view();
    expect(fixLink(scenarios, ['/assistant/knowledge', '/today'])).toBeNull();
    expect(fixLink(scenarios, ['/assistant/knowledge', '/assistant/scenarios'])).toEqual({ path: '/assistant/scenarios', label: 'Assistant → Scenarios' });
    expect(fixLink(scenarios, [])).toBeNull();

    // A link into this page's own section matches the page's route, hash aside.
    const who = view({ fix: { path: '/assistant/setup#who', label: 'Setup → Who it is' } });
    expect(fixLink(who, ['/assistant/setup'])).toEqual({ path: '/assistant/setup#who', label: 'Setup → Who it is' });
    expect(fixLink(who, ['/assistant/scenarios'])).toBeNull();

    // A staff member's routes lack the admin page: no link, so no dead end.
    const teams = view({ fix: { path: '/settings/inbox#teams', label: 'Settings → Teams' } });
    expect(fixLink(teams, ['/today', '/settings', '/assistant/setup'])).toBeNull();
    expect(fixLink(teams, ['/today', '/settings/inbox'])).toEqual({ path: '/settings/inbox#teams', label: 'Settings → Teams' });

    // A pattern with a parameter is a different route from the bare path.
    expect(fixLink(scenarios, ['/assistant/scenarios/:key'])).toBeNull();
    // Nothing fixes it yet: never a link.
    expect(fixLink(view({ fix: null }), ['/assistant/scenarios'])).toBeNull();
  });
});

describe('persona and hours errors mirror the server', () => {
  it('accepts a persona inside every limit, exactly at it', () => {
    expect(personaErrors(persona())).toEqual({});
    expect(
      personaErrors(
        persona({
          name: exactly(80),
          job: exactly(200),
          human_name: exactly(60),
          guidelines: Array.from({ length: 8 }, () => exactly(200)),
          greetings: { text: exactly(320, SAY), chat: exactly(200, SAY), after_hours: exactly(320) },
        }),
      ),
    ).toEqual({});
  });

  it('names a field one past its limit, or empty, by the server\'s own field path', () => {
    const over = (p: PersonaInput) => Object.keys(personaErrors(p));
    expect(over(persona({ name: exactly(81) }))).toEqual(['name']);
    expect(over(persona({ job: exactly(201) }))).toEqual(['job']);
    expect(over(persona({ human_name: exactly(61) }))).toEqual(['human_name']);
    expect(over(persona({ greetings: greetings({ text: exactly(321, SAY) }) }))).toEqual(['greetings.text']);
    expect(over(persona({ greetings: greetings({ chat: exactly(201, SAY) }) }))).toEqual(['greetings.chat']);
    expect(over(persona({ greetings: greetings({ after_hours: exactly(321) }) }))).toEqual(['greetings.after_hours']);
    expect(over(persona({ guidelines: [exactly(201)] }))).toEqual(['guidelines.0']);
    expect(over(persona({ guidelines: ['Fine.', exactly(201)] }))).toEqual(['guidelines.1']);
    // 1 to 8 guidelines
    expect(over(persona({ guidelines: [] }))).toEqual(['guidelines']);
    expect(over(persona({ guidelines: Array.from({ length: 9 }, () => 'Rule.') }))).toEqual(['guidelines']);
    // Empty, or only spaces (the server trims first)
    expect(over(persona({ name: '' }))).toEqual(['name']);
    expect(over(persona({ job: '   ' }))).toEqual(['job']);
    expect(over(persona({ human_name: ' ' }))).toEqual(['human_name']);
    expect(over(persona({ greetings: greetings({ after_hours: '' }) }))).toEqual(['greetings.after_hours']);
    expect(over(persona({ guidelines: ['Fine.', '  '] }))).toEqual(['guidelines.1']);
    // The limit counts what is saved: spaces around a value do not count.
    expect(over(persona({ name: ` ${exactly(80)} ` }))).toEqual([]);
    // Each message says what to do.
    expect(personaErrors(persona({ name: exactly(81) })).name).toBe('At most 80 characters.');
    expect(personaErrors(persona({ guidelines: [] })).guidelines).toBe('Add at least one guideline.');
  });

  it('wants "virtual assistant" in the text and chat greetings, in any case', () => {
    expect(Object.keys(personaErrors(persona({ greetings: greetings({ text: 'Hi.', chat: 'Hello.' }) })))).toEqual(['greetings.text', 'greetings.chat']);
    expect(personaErrors(persona({ greetings: greetings({ text: 'Hi.' }) }))['greetings.text']).toBe('Say that it is a virtual assistant.');
    expect(personaErrors(persona({ greetings: greetings({ text: "Hi, I'm the Virtual Assistant.", chat: 'Hi, VIRTUAL ASSISTANT here.' }) }))).toEqual({});
    // The after-hours greeting need not say it.
    expect(personaErrors(persona({ greetings: greetings({ after_hours: 'We are closed.' }) }))).toEqual({});
  });

  it('checks each weekday\'s hours: real times, closing after opening', () => {
    const week = (over: Partial<Record<Weekday, { open: string; close: string } | null>>): PracticeProfile['hours'] => ({
      mon: { open: '07:30', close: '16:30' },
      tue: { open: '07:30', close: '16:30' },
      wed: { open: '07:30', close: '16:30' },
      thu: { open: '07:30', close: '16:30' },
      fri: { open: '07:30', close: '16:30' },
      sat: null,
      sun: null,
      ...over,
    });
    expect(hoursErrors(week({}))).toEqual({});
    // The day's edges: midnight to the last minute is valid.
    expect(hoursErrors(week({ sat: { open: '00:00', close: '23:59' } }))).toEqual({});
    // Close is exclusive and must come after open.
    expect(Object.keys(hoursErrors(week({ mon: { open: '09:00', close: '09:00' } })))).toEqual(['mon']);
    expect(Object.keys(hoursErrors(week({ tue: { open: '17:00', close: '09:00' }, sun: { open: '10:00', close: '08:00' } })))).toEqual(['tue', 'sun']);
    expect(hoursErrors(week({ mon: { open: '17:00', close: '09:00' } })).mon).toBe('Close after it opens.');
    // Not a time of day
    expect(Object.keys(hoursErrors(week({ wed: { open: '24:00', close: '23:59' } })))).toEqual(['wed']);
    expect(Object.keys(hoursErrors(week({ thu: { open: '9:00', close: '17:00' } })))).toEqual(['thu']);
    expect(Object.keys(hoursErrors(week({ fri: { open: '09:00', close: '17:60' } })))).toEqual(['fri']);
    expect(hoursErrors(week({ fri: { open: '', close: '17:00' } })).fri).toBe('Use times like 09:00.');
  });
});

describe('score tones', () => {
  it('is success from 80, warning from 50, danger below', () => {
    expect(scoreTone(100)).toBe('success');
    expect(scoreTone(80)).toBe('success');
    expect(scoreTone(79)).toBe('warning');
    expect(scoreTone(50)).toBe('warning');
    expect(scoreTone(49)).toBe('danger');
    expect(scoreTone(0)).toBe('danger');
  });
});

describe('the page\'s helpers', () => {
  it('turns the server\'s refusals into messages beside their fields', () => {
    expect(serverFieldErrors('invalid_request', 'invalid: name, greetings.text')).toEqual({ name: 'Not accepted.', 'greetings.text': 'Not accepted.' });
    expect(serverFieldErrors('invalid_request', 'invalid: languages')).toEqual({ languages: 'Not accepted.' });
    expect(serverFieldErrors('greeting_disclosure', 'greetings.text, greetings.chat')).toEqual({
      'greetings.text': 'Say that it is a virtual assistant.',
      'greetings.chat': 'Say that it is a virtual assistant.',
    });
    expect(serverFieldErrors('greeting_unsafe', 'greetings.chat: amount, impersonation; greetings.after_hours: guarantee')).toEqual({
      'greetings.chat': 'Held by the outbound checks: a price, speaking as a person.',
      'greetings.after_hours': 'Held by the outbound checks: a promised outcome.',
    });
    // Anything else says nothing about a field.
    expect(serverFieldErrors('forbidden', '')).toEqual({});
  });

  it('moves a list item up or down and stops at the ends', () => {
    expect(moveItem(['a', 'b', 'c'], 1, -1)).toEqual(['b', 'a', 'c']);
    expect(moveItem(['a', 'b', 'c'], 1, 1)).toEqual(['a', 'c', 'b']);
    expect(moveItem(['a', 'b', 'c'], 0, -1)).toEqual(['a', 'b', 'c']);
    expect(moveItem(['a', 'b', 'c'], 2, 1)).toEqual(['a', 'b', 'c']);
  });

  it('offers times in 15-minute steps, and writes numbers the way the server stores them', () => {
    expect(QUARTER_HOURS).toHaveLength(96);
    expect([QUARTER_HOURS[0], QUARTER_HOURS[1], QUARTER_HOURS[95]]).toEqual(['00:00', '00:15', '23:45']);
    expect(toE164('(602) 555-0142')).toBe('+16025550142');
    expect(toE164('602.555.0142')).toBe('+16025550142');
    expect(toE164('1 602 555 0142')).toBe('+16025550142');
    expect(toE164('+1 602 555 0142')).toBe('+16025550142');
    // What is not a US number is left for the server to judge, only stripped of its punctuation.
    expect(toE164('+44 20 7946 0958')).toBe('+442079460958');
    expect(toE164('')).toBe('');
  });

  it('greys a holiday that is before today, in the practice\'s own calendar', () => {
    expect(isPastDate('2026-11-09', '2026-11-10')).toBe(true);
    expect(isPastDate('2026-11-10', '2026-11-10')).toBe(false);
    expect(isPastDate('2026-12-25', '2026-11-10')).toBe(false);
  });
});

// The persona route validates all of its sections at once, so a Save in one section can be refused over another's fields.
describe('a refusal that names another section', () => {
  const isWho = (p: string): boolean => /^(name|job|human_name|guidelines)(\.|$)/.test(p);
  const isGreetings = (p: string): boolean => p.startsWith('greetings.');
  const held = 'Held by the outbound checks: speaking as a person.';

  it('says what each field is called and which section holds it', () => {
    expect(SECTION_TITLES).toEqual({ who: 'Who it is', greetings: 'What it says first' });
    expect(fieldLabel('name')).toEqual({ label: 'Name', section: 'who' });
    expect(fieldLabel('job')).toEqual({ label: 'Job', section: 'who' });
    expect(fieldLabel('human_name')).toEqual({ label: 'Human contact', section: 'who' });
    expect(fieldLabel('guidelines.0')).toEqual({ label: 'Guideline 1', section: 'who' });
    expect(fieldLabel('guidelines.2')).toEqual({ label: 'Guideline 3', section: 'who' });
    expect(fieldLabel('greetings.text')).toEqual({ label: 'Text greeting', section: 'greetings' });
    expect(fieldLabel('greetings.chat')).toEqual({ label: 'Chat greeting', section: 'greetings' });
    expect(fieldLabel('greetings.after_hours')).toEqual({ label: 'After hours', section: 'greetings' });
    expect(fieldLabel('languages')).toEqual({ label: 'languages', section: null });
  });

  it('tells Who that the greetings would no longer pass, and keeps no field of its own', () => {
    const r = refusalFor({ 'greetings.text': held, 'greetings.chat': held }, isWho);
    expect(r.fields).toEqual({});
    expect(r.message).toBe(`Not saved. Text greeting and Chat greeting in \u201CWhat it says first\u201D would no longer pass: ${held}`);
  });

  it('keeps Greetings\' own fields beside them and says nothing more', () => {
    const fields = { 'greetings.text': held, 'greetings.chat': 'Say that it is a virtual assistant.' };
    expect(refusalFor(fields, isGreetings)).toEqual({ fields, message: null });
  });

  it('keeps the own field of a mixed refusal and gives the message for the other', () => {
    const r = refusalFor({ human_name: 'Not accepted.', 'greetings.chat': held }, isWho);
    expect(r.fields).toEqual({ human_name: 'Not accepted.' });
    expect(r.message).toBe(`Not saved. Chat greeting in \u201CWhat it says first\u201D would no longer pass: ${held}`);
  });

  it('names the other fields without a section when they are not in one section', () => {
    expect(refusalFor({ languages: 'Not accepted.' }, isWho)).toEqual({ fields: {}, message: 'Not saved. languages would no longer pass: Not accepted.' });
    const r = refusalFor({ 'greetings.chat': held, languages: 'Not accepted.' }, isWho);
    expect(r.message).toBe(`Not saved. Chat greeting and languages would no longer pass: ${held}`);
  });

  it('joins three labels with commas and a last "and", in the server\'s order', () => {
    const r = refusalFor({ 'greetings.after_hours': held, 'greetings.text': 'x', 'greetings.chat': 'y' }, isWho);
    expect(r.message).toBe(`Not saved. After hours, Text greeting and Chat greeting in \u201CWhat it says first\u201D would no longer pass: ${held}`);
  });

  it('is what the forms show: the live trigger reads in Who, a plain refusal stays plain', () => {
    const live = new ApiError(422, 'greeting_unsafe', 'greetings.text: impersonation; greetings.chat: impersonation');
    const r = refusal(live, isWho);
    expect(r.fields).toEqual({});
    expect(r.message).toBe(`Not saved. Text greeting and Chat greeting in \u201CWhat it says first\u201D would no longer pass: ${held}`);
    expect(refusal(live, isGreetings).message).toBeNull();
    expect(refusal(new ApiError(403, 'forbidden', 'Not allowed.'), isWho)).toEqual({ fields: {}, message: 'Not allowed.' });
  });
});
