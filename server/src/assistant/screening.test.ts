import { describe, expect, it } from 'vitest';
import type { MessageRow } from '../contracts.js';
import { detectInbound } from './guardrails/detect.js';
import { withGreeting } from './policy.js';
import { joinAnswers, readAnswer, redFlagQuestion, SCREENING_SCENARIO, SCREENING_WINDOW_MS, screeningAnswers, screeningOpen } from './screening.js';
import { fixedText } from './texts.js';

// In-memory rows: the reader is pure, so no database. Times are fixed and handed in; no clock is read.
const NOW = Date.parse('2026-11-16T16:00:00.000Z');
const MINUTE = 60_000;
const at = (msAgo: number): string => new Date(NOW - msAgo).toISOString();

let nextId = 1;
const row = (o: Partial<MessageRow>): MessageRow => ({
  id: nextId++,
  conversation_id: 1,
  kind: 'message',
  direction: 'in',
  author_kind: 'patient',
  author_id: null,
  body: '',
  subject: null,
  media: [],
  provider_message_id: null,
  delivery: null,
  draft_state: null,
  created_at: at(30 * MINUTE),
  updated_at: at(30 * MINUTE),
  ...o,
});
const patient = (body: string, msAgo = 20 * MINUTE): MessageRow => row({ body, created_at: at(msAgo), updated_at: at(msAgo) });
const out = (body: string, o: Partial<MessageRow> = {}, msAgo = 15 * MINUTE): MessageRow =>
  row({ direction: 'out', author_kind: 'assistant', body, delivery: 'sent', created_at: at(msAgo), updated_at: at(msAgo), ...o });
const question = (lang: 'en' | 'es' = 'en', again = false, o: Partial<MessageRow> = {}, msAgo = 15 * MINUTE): MessageRow =>
  out(fixedText(again ? 'screening_red_flags_again' : 'screening_red_flags', lang), o, msAgo);

const GREETING = "Hi, this is Ava, the practice's virtual assistant.";
// A greeting after hours has two lines of its own (policy.ts greetingFor).
const GREETING_CLOSED = `${GREETING}\nWe're closed right now, but I can help.`;

const emergencyIn = (text: string): boolean => detectInbound(text, { langs: ['en', 'es'], humanName: 'Mira' }).some((h) => h.key === 'emergency');

describe('the screening', () => {
  it('names its scenario and its 24-hour window', () => {
    expect(SCREENING_SCENARIO).toBe('emergency_broken_tooth');
    expect(SCREENING_WINDOW_MS).toBe(24 * 3_600_000);
  });

  it('reads a yes, a no, or neither; "not sure" and "no sé" are never a no', () => {
    const table: Record<'yes' | 'no' | 'unclear', string[]> = {
      yes: ['Yes', 'yes!!', 'YES, bleeding a lot', 'Yeah I think so', 'yep', 'y', 'Sí', 'si', 'Si, tengo fiebre', 'Claro que sí', 'No... actually yes'],
      no: ['No', 'no.', 'Nope, just pain', 'None of those', 'Nothing like that', 'Not really', 'No, no tengo nada de eso', 'Ninguno', 'Nada', 'n'],
      unclear: [
        'Not sure',
        "I'm not sure",
        'no idea',
        'I don’t know',
        "I don't know",
        'idk',
        'Maybe',
        'No sé',
        'no se',
        'No estoy segura',
        'Tal vez',
        'No sé si es fiebre',
        'a little swelling',
        'what do you mean?',
        '',
        '👍',
      ],
    };
    for (const [want, texts] of Object.entries(table)) {
      for (const text of texts) expect.soft(readAnswer([text]), JSON.stringify(text)).toBe(want);
    }
    // "Sí" with a combining accent reads as the precomposed one.
    expect(readAnswer(['Sí'])).toBe('yes');
    // Several messages: a yes anywhere wins, then a don't-know anywhere, then the first message's no.
    expect(readAnswer(['No', 'just a chip'])).toBe('no');
    expect(readAnswer(['No', 'not sure about a fever'])).toBe('unclear');
    expect(readAnswer(['no', 'yes'])).toBe('yes');
    expect(readAnswer(['just a chip', 'No'])).toBe('unclear');
    expect(readAnswer([])).toBe('unclear');
  });

  it('finds its red-flag question as the newest message the patient could see, in either language, with or without a greeting', () => {
    for (const lang of ['en', 'es'] as const) {
      for (const again of [false, true]) {
        const text = fixedText(again ? 'screening_red_flags_again' : 'screening_red_flags', lang);
        for (const body of [text, withGreeting(GREETING, text), withGreeting(GREETING_CLOSED, text)]) {
          const history = [patient('I broke a tooth', 20 * MINUTE), out(body)];
          expect(redFlagQuestion(history), `${lang} again=${again} ${JSON.stringify(body.slice(0, 12))}`).toEqual({ again, lang });
          // The patient's answer after it does not close it.
          expect(redFlagQuestion([...history, patient('No', 5 * MINUTE)])).toEqual({ again, lang });
        }
      }
    }
    const asked = [patient('I broke a tooth', 20 * MINUTE), question('en')];
    // Any later message the patient could see closes it: a staff reply, the assistant's own next message.
    expect(redFlagQuestion([...asked, out('Dr. Hale will call you shortly.', { author_kind: 'staff', author_id: 7 }, 10 * MINUTE)])).toBeNull();
    expect(redFlagQuestion([...asked, out('Which day works for you?', {}, 10 * MINUTE)])).toBeNull();
    expect(redFlagQuestion([...asked, out('Text from the office phone.', { author_kind: 'business_phone' }, 10 * MINUTE)])).toBeNull();
    // A message the patient never saw does not: a note, a pending draft, a blocked or failed send.
    expect(redFlagQuestion([...asked, row({ kind: 'note', direction: 'internal', author_kind: 'staff', body: 'Watch this one.' })])).toEqual({ again: false, lang: 'en' });
    expect(redFlagQuestion([...asked, row({ kind: 'draft', direction: 'internal', author_kind: 'assistant', body: 'Draft', draft_state: 'pending' })])).toEqual({
      again: false,
      lang: 'en',
    });
    expect(redFlagQuestion([...asked, out('Held back.', { delivery: 'blocked' }, 10 * MINUTE)])).toEqual({ again: false, lang: 'en' });
    // A question that was blocked or failed was never asked.
    for (const delivery of ['blocked', 'failed'] as const) {
      expect(redFlagQuestion([patient('I broke a tooth'), question('en', false, { delivery })]), delivery).toBeNull();
      expect(redFlagQuestion([patient('I broke a tooth'), out('Hello!', {}, 30 * MINUTE), question('es', true, { delivery })]), delivery).toBeNull();
    }
    // A pending draft of the question, or the patient quoting it back, is not the question.
    expect(redFlagQuestion([row({ kind: 'draft', direction: 'internal', author_kind: 'assistant', body: fixedText('screening_red_flags', 'en'), draft_state: 'pending' })])).toBeNull();
    expect(redFlagQuestion([patient(fixedText('screening_red_flags', 'en'))])).toBeNull();
    // Another text, or the question with words added after it, is not the question.
    expect(redFlagQuestion([out(`${fixedText('screening_red_flags', 'en')} Thanks!`)])).toBeNull();
    expect(redFlagQuestion([])).toBeNull();
  });

  it('stays open for 24 hours after its question, until a staff message', () => {
    const inside = SCREENING_WINDOW_MS - MINUTE;
    const past = SCREENING_WINDOW_MS + MINUTE;
    expect(screeningOpen([patient('I broke a tooth', inside + MINUTE), question('en', false, {}, inside)], NOW)).toBe(true);
    expect(screeningOpen([patient('I broke a tooth', past + MINUTE), question('en', false, {}, past)], NOW)).toBe(false);
    expect(screeningOpen([question('es', true, {}, SCREENING_WINDOW_MS)], NOW)).toBe(false);
    // Either text opens it; the assistant's next message does not close it.
    expect(screeningOpen([question('es', true), out('Which day works for you?', {}, 5 * MINUTE)], NOW)).toBe(true);
    // A staff message after the question closes it, whoever sent it; one before it does not.
    for (const author_kind of ['staff', 'break_glass', 'business_phone'] as const) {
      expect(screeningOpen([question('en'), out('We will call you.', { author_kind }, 5 * MINUTE)], NOW), author_kind).toBe(false);
      expect(screeningOpen([out('We will call you.', { author_kind }, 60 * MINUTE), question('en')], NOW), author_kind).toBe(true);
    }
    // A staff note is not a message to the patient.
    expect(screeningOpen([question('en'), row({ kind: 'note', direction: 'internal', author_kind: 'staff', body: 'Calling now.' })], NOW)).toBe(true);
    // No question, or one that never went out.
    expect(screeningOpen([patient('I broke a tooth')], NOW)).toBe(false);
    expect(screeningOpen([question('en', false, { delivery: 'failed' })], NOW)).toBe(false);
  });

  it("joins the patient's answers so the real detector finds a red flag whose parts came in separate messages", () => {
    const history = [patient('my cheek is swollen', 20 * MINUTE), question('en', false, {}, 15 * MINUTE), patient('No', 10 * MINUTE)];
    const answers = screeningAnswers(history, ['fever since last night'], NOW);
    expect(answers).toEqual(['my cheek is swollen', 'No', 'fever since last night']);
    expect(emergencyIn(joinAnswers(answers))).toBe(true);
    // Joined as the engine joins a turn's own texts, the "No" would negate the next message's fever.
    expect(emergencyIn(answers.join('\n'))).toBe(false);
    // In Spanish too: "No" and "tengo fiebre" are not "no tengo fiebre".
    expect(emergencyIn(joinAnswers(['se me hincha la cara', 'No', 'tengo fiebre']))).toBe(true);
    expect(emergencyIn(['se me hincha la cara', 'No', 'tengo fiebre'].join('\n'))).toBe(false);
    // A negation inside one message still negates.
    expect(emergencyIn(joinAnswers(screeningAnswers([patient('my cheek is swollen', 20 * MINUTE), question('en')], ['no fever'], NOW)))).toBe(false);

    // The question's own words never reach the joined text, though it names every red flag.
    const asked = [patient('I chipped a tooth', 20 * MINUTE), question('en', false, {}, 15 * MINUTE), out(fixedText('screening_red_flags_again', 'en'), {}, 8 * MINUTE)];
    const joined = joinAnswers(screeningAnswers(asked, ['No'], NOW));
    expect(joined).not.toMatch(/swelling|fever|bleeding|breathing/i);
    expect(emergencyIn(joined)).toBe(false);
  });

  it("keeps only the patient's own messages inside the window and after the newest staff message, then this turn's texts", () => {
    const history = [
      patient('old message from last week', SCREENING_WINDOW_MS + MINUTE),
      patient('before the staff reply', 60 * MINUTE),
      out('This is the front desk.', { author_kind: 'staff', author_id: 3 }, 50 * MINUTE),
      patient('I broke a tooth', 20 * MINUTE),
      question('en', false, {}, 15 * MINUTE),
      out('Held back.', { delivery: 'blocked' }, 12 * MINUTE),
      row({ kind: 'note', direction: 'internal', author_kind: 'staff', body: 'note' }),
      patient('No', 10 * MINUTE),
    ];
    expect(screeningAnswers(history, ['my lip is swollen'], NOW)).toEqual(['I broke a tooth', 'No', 'my lip is swollen']);
    // An email's subject is part of what the patient wrote.
    expect(screeningAnswers([row({ body: 'body text', subject: 'Re: tooth', created_at: at(MINUTE) })], [], NOW)).toEqual(['Re: tooth\nbody text']);
  });
});
