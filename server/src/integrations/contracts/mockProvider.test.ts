import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { EmailSendRequest, MOCK_SIGNATURE_HEADER, MOCK_TIMESTAMP_HEADER, signMockWebhook, verifyMockWebhook } from './mockProvider.js';

const SECRET = 'invented-webhook-secret-for-tests-0001';
const BODY = JSON.stringify({ type: 'sms.status', event_id: 'evt_1', id: 'sms_1', status: 'sent', error_code: null, at: '2026-11-10T17:00:00.000Z' });
const NOW = Date.UTC(2026, 10, 10, 17, 0, 0);

function headersFor(ts: number): { signature: string; timestamp: string } {
  return { signature: signMockWebhook(SECRET, ts, BODY), timestamp: String(ts) };
}

describe('mock webhook signature', () => {
  it('names its two headers', () => {
    expect(MOCK_SIGNATURE_HEADER).toBe('x-mock-signature');
    expect(MOCK_TIMESTAMP_HEADER).toBe('x-mock-timestamp');
  });

  it('a signed webhook verifies', () => {
    const headers = headersFor(NOW);
    // The scheme from the contract: hex HMAC-SHA256 of `${timestampMs}.${rawBody}`.
    expect(headers.signature).toBe(createHmac('sha256', SECRET).update(`${NOW}.${BODY}`).digest('hex'));
    expect(verifyMockWebhook(SECRET, headers, BODY, NOW)).toEqual({ ok: true });
    // Within the window, either side of now.
    expect(verifyMockWebhook(SECRET, headers, BODY, NOW + 299_000)).toEqual({ ok: true });
    expect(verifyMockWebhook(SECRET, headers, BODY, NOW - 299_000)).toEqual({ ok: true });
  });

  it('a wrong secret, a changed body, a missing header and a timestamp outside five minutes do not', () => {
    const headers = headersFor(NOW);
    expect(verifyMockWebhook('another-invented-secret-for-tests-0002', headers, BODY, NOW)).toEqual({ ok: false, reason: 'bad_signature' });
    expect(verifyMockWebhook(SECRET, headers, `${BODY} `, NOW)).toEqual({ ok: false, reason: 'bad_signature' });
    // The timestamp is part of what is signed: moving it breaks the signature.
    expect(verifyMockWebhook(SECRET, { ...headers, timestamp: String(NOW + 1) }, BODY, NOW)).toEqual({ ok: false, reason: 'bad_signature' });
    expect(verifyMockWebhook(SECRET, { timestamp: headers.timestamp }, BODY, NOW)).toEqual({ ok: false, reason: 'missing' });
    expect(verifyMockWebhook(SECRET, { signature: headers.signature }, BODY, NOW)).toEqual({ ok: false, reason: 'missing' });
    expect(verifyMockWebhook(SECRET, {}, BODY, NOW)).toEqual({ ok: false, reason: 'missing' });
    expect(verifyMockWebhook(SECRET, { signature: '', timestamp: '' }, BODY, NOW)).toEqual({ ok: false, reason: 'missing' });
    // A correctly signed message that is too old or too far ahead is stale, not forged.
    expect(verifyMockWebhook(SECRET, headers, BODY, NOW + 300_001)).toEqual({ ok: false, reason: 'stale' });
    expect(verifyMockWebhook(SECRET, headers, BODY, NOW - 300_001)).toEqual({ ok: false, reason: 'stale' });
    // The tolerance is a parameter.
    expect(verifyMockWebhook(SECRET, headers, BODY, NOW + 10_000, 5_000)).toEqual({ ok: false, reason: 'stale' });
    expect(verifyMockWebhook(SECRET, headers, BODY, NOW + 4_000, 5_000)).toEqual({ ok: true });
    // A timestamp that is not a number cannot have been signed by us.
    expect(verifyMockWebhook(SECRET, { signature: headers.signature, timestamp: 'yesterday' }, BODY, NOW)).toEqual({ ok: false, reason: 'bad_signature' });
  });

  it('a timestamp written with leading zeros is refused, even when signed', () => {
    // `0${NOW}` reads as the same number as NOW, so NOW's own signature would pass under it: one timestamp has exactly
    // one spelling, the one that was signed.
    const { signature } = headersFor(NOW);
    for (const timestamp of [`0${NOW}`, `00${NOW}`]) {
      expect(verifyMockWebhook(SECRET, { signature, timestamp }, BODY, NOW), timestamp).toEqual({ ok: false, reason: 'bad_signature' });
    }
    expect(verifyMockWebhook(SECRET, { signature: signMockWebhook(SECRET, 123, BODY), timestamp: '0123' }, BODY, 123)).toEqual({ ok: false, reason: 'bad_signature' });
    // The same message under its plain spelling verifies, and a lone zero is a plain spelling.
    expect(verifyMockWebhook(SECRET, { signature, timestamp: String(NOW) }, BODY, NOW)).toEqual({ ok: true });
    expect(verifyMockWebhook(SECRET, { signature: signMockWebhook(SECRET, 0, BODY), timestamp: '0' }, BODY, 0)).toEqual({ ok: true });
  });

  it('the comparison does not throw on a signature of the wrong length', () => {
    const good = headersFor(NOW);
    for (const signature of ['abc', good.signature.slice(0, 10), `${good.signature}00`, 'z'.repeat(64), 'é'.repeat(64), good.signature.toUpperCase().slice(1)]) {
      expect(verifyMockWebhook(SECRET, { signature, timestamp: good.timestamp }, BODY, NOW)).toEqual({ ok: false, reason: 'bad_signature' });
    }
  });
});

describe('mock email send request', () => {
  it('an email send with CR or LF in its subject or thread headers is refused', () => {
    // A fictional patient and an invented practice address.
    const ok = {
      from: 'frontdesk@example.com',
      to: 'wren.halloway@example.com',
      subject: 'Re: Cleaning question',
      text: 'Friday at 9 is open.\r\nSee you then.',
      in_reply_to: '<m1.thread@example.com>',
      references: ['<m0.thread@example.com>', '<m1.thread@example.com>'],
    };
    // Line breaks in the text are the message; in a header they would start a new header.
    expect(EmailSendRequest.safeParse(ok).success).toBe(true);
    const cases: [string, Record<string, unknown>][] = [
      ['CR LF in subject', { subject: 'Hi\r\nBcc: leak@example.com' }],
      ['LF in subject', { subject: 'Hi\nBcc: leak@example.com' }],
      ['CR in subject', { subject: 'Hi\rBcc: leak@example.com' }],
      ['CR LF in in_reply_to', { in_reply_to: '<a1@example.com>\r\nBcc: leak@example.com' }],
      ['LF in in_reply_to', { in_reply_to: '<a1@example.com>\n' }],
      ['CR in a references entry', { references: ['<m0.thread@example.com>', '<a1@example.com>\rBcc: leak@example.com'] }],
      ['LF in a references entry', { references: ['<a1@example.com>\nBcc: leak@example.com'] }],
    ];
    for (const [name, change] of cases) {
      const parsed = EmailSendRequest.safeParse({ ...ok, ...change });
      expect(parsed.success, name).toBe(false);
    }
  });
});
