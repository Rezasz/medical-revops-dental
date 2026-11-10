import { afterEach, describe, expect, it } from 'vitest';
import { tmpDb, type TmpDb } from '../../test/helpers.js';
import { openPatientConversation, recordInbound, recordOutbound } from '../conversations/core.js';
import { DEFAULT_PRACTICE_PROFILE, savePracticeProfile } from '../practice/profile.js';
import { emailThreadFor } from './thread.js';

let t: TmpDb | undefined;
afterEach(() => {
  t?.cleanup();
  t = undefined;
});

// A fictional patient.
const PATIENT = 'wren.halloway@example.com';
const inbound = (db: TmpDb['db'], subject: string, messageId: string) =>
  recordInbound(db, { channel: 'email', address: PATIENT, body: 'A question about my visit.', subject, provider_message_id: messageId });

describe('email threading', () => {
  it('a reply threads on the last inbound Message-ID and subject', () => {
    t = tmpDb();
    const { db } = t;
    // An invented practice name: the fallback subject reads the saved profile.
    savePracticeProfile(db, { ...DEFAULT_PRACTICE_PROFILE, name: 'Saguaro Family Dental' });
    const fresh = openPatientConversation(db, { channel: 'email', address: PATIENT }, { kind: 'system' }).conversation;
    expect(emailThreadFor(db, fresh.id)).toEqual({ subject: 'Message from Saguaro Family Dental', in_reply_to: null, references: [] });

    const ids = Array.from({ length: 12 }, (_, i) => `<m${i + 1}.thread@example.com>`);
    ids.forEach((id, i) => inbound(db, i === 11 ? 'RE: re: Cleaning question' : 'Cleaning question', id));
    // An outbound message with a provider id is not part of what the patient's thread answers.
    recordOutbound(db, fresh.id, { body: 'Thanks, we will call.', author: { kind: 'system' }, delivery: 'sent', provider_message_id: '<out1@example.com>' });

    expect(emailThreadFor(db, fresh.id)).toEqual({
      subject: 'Re: Cleaning question',
      in_reply_to: '<m12.thread@example.com>',
      // The last ten, oldest first.
      references: ids.slice(2),
    });

    // A plain subject gets one "Re: ".
    inbound(db, 'New question', '<m13.thread@example.com>');
    expect(emailThreadFor(db, fresh.id)).toMatchObject({ subject: 'Re: New question', in_reply_to: '<m13.thread@example.com>' });
  });

  it('control characters in the inbound subject never reach the reply, and its subject stays within 200 characters', () => {
    t = tmpDb();
    const { db } = t;
    savePracticeProfile(db, { ...DEFAULT_PRACTICE_PROFILE, name: 'Saguaro Family Dental' });
    const id = openPatientConversation(db, { channel: 'email', address: PATIENT }, { kind: 'system' }).conversation.id;
    const CONTROL = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/;
    let n = 0;
    const replyTo = (subject: string): string => {
      inbound(db, subject, `<c${++n}.thread@example.com>`);
      const { subject: reply } = emailThreadFor(db, id);
      expect(reply, JSON.stringify(subject)).not.toMatch(CONTROL);
      expect(reply.length, JSON.stringify(subject)).toBeLessThanOrEqual(200);
      return reply;
    };

    // A header injection: the line break becomes a space, so "Bcc:" is only words in the subject.
    expect(replyTo('Hi\r\nBcc: leak@example.com')).toBe('Re: Hi Bcc: leak@example.com');
    // Every other control character too, before the reply prefixes are read.
    expect(replyTo('Re:\u0000 Crown\u2028fitting\u0085 \t\u007f\u2029time\u001b')).toBe('Re: Crown fitting time');
    // Nothing left: the practice's own subject.
    expect(replyTo('\r\n\t\u0000')).toBe('Message from Saguaro Family Dental');
    // The provider's own maximum, 200, still fits after "Re: ": the topic is cut.
    expect(replyTo('s'.repeat(200))).toBe(`Re: ${'s'.repeat(196)}`);
    // A cut never splits a character in two.
    expect(replyTo(`${'x'.repeat(195)}\u{1F600}\u{1F600}`)).toBe(`Re: ${'x'.repeat(195)}`);
  });

  it('a Message-ID that is not one bracketed token is left out of in_reply_to and references', () => {
    t = tmpDb();
    const { db } = t;
    const id = openPatientConversation(db, { channel: 'email', address: PATIENT }, { kind: 'system' }).conversation.id;
    const longest = `<${'k'.repeat(298)}>`;
    const ids = [
      '<ok1.thread@example.com>',
      '<a1@example.com>\r\nBcc: leak@example.com',
      `<${'i'.repeat(400)}@example.com>`,
      `<${'k'.repeat(299)}>`,
      'bare.thread@example.com',
      '<two@example.com> <three@example.com>',
      '<nul\u0000.thread@example.com>',
      longest,
      '<ok2.thread@example.com>',
    ];
    for (const messageId of ids) inbound(db, 'Cleaning question', messageId);
    expect(emailThreadFor(db, id)).toEqual({
      subject: 'Re: Cleaning question',
      in_reply_to: '<ok2.thread@example.com>',
      references: ['<ok1.thread@example.com>', longest, '<ok2.thread@example.com>'],
    });

    // The message being answered has no usable id: no In-Reply-To, and the thread's good ids still stand.
    inbound(db, 'Cleaning question', '<last.thread@example.com>\n');
    expect(emailThreadFor(db, id)).toEqual({
      subject: 'Re: Cleaning question',
      in_reply_to: null,
      references: ['<ok1.thread@example.com>', longest, '<ok2.thread@example.com>'],
    });
  });

  it('a long practice name with a line break still gives a clean subject of at most 200 characters', () => {
    t = tmpDb();
    const { db } = t;
    // An invented name an admin might paste: a line break, a tab, and far past the provider's limit.
    savePracticeProfile(db, { ...DEFAULT_PRACTICE_PROFILE, name: `Saguaro Family\r\nDental\tand ${'Orthodontics '.repeat(20)}` });
    const fresh = openPatientConversation(db, { channel: 'email', address: PATIENT }, { kind: 'system' }).conversation;
    const { subject } = emailThreadFor(db, fresh.id);
    expect(subject).not.toMatch(/[\u0000-\u001F\u007F-\u009F\u2028\u2029]/);
    expect(subject.length).toBeLessThanOrEqual(200);
    expect(subject.startsWith('Message from Saguaro Family Dental and Orthodontics Orthodontics')).toBe(true);
    expect(subject).toBe(subject.trim());
    expect(subject).not.toMatch(/\s{2}/);

    // A surrogate pair is never cut in half at the cap.
    savePracticeProfile(db, { ...DEFAULT_PRACTICE_PROFILE, name: `${'a'.repeat(186)}\u{1F9B7}x` });
    const capped = emailThreadFor(db, fresh.id).subject;
    expect(capped.length).toBeLessThanOrEqual(200);
    expect(capped).not.toMatch(/[\uD800-\uDBFF]$/);
  });
});
