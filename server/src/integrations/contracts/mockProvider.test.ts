import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { MOCK_SIGNATURE_HEADER, MOCK_TIMESTAMP_HEADER, signMockWebhook, verifyMockWebhook } from './mockProvider.js';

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

  it('the comparison does not throw on a signature of the wrong length', () => {
    const good = headersFor(NOW);
    for (const signature of ['abc', good.signature.slice(0, 10), `${good.signature}00`, 'z'.repeat(64), 'é'.repeat(64), good.signature.toUpperCase().slice(1)]) {
      expect(verifyMockWebhook(SECRET, { signature, timestamp: good.timestamp }, BODY, NOW)).toEqual({ ok: false, reason: 'bad_signature' });
    }
  });
});
