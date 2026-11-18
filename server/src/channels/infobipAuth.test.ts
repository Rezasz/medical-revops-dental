import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { verifyInfobipRequest } from './infobipAuth.js';

// An invented webhook secret, as an admin generates one.
const SECRET = 'feedfacefeedfacefeedface';
const BODY = Buffer.from('{"results":[{"messageId":"2491729790183409612","text":"Hi"}]}', 'utf8');
const basic = (user: string, password: string): string => `Basic ${Buffer.from(`${user}:${password}`, 'utf8').toString('base64')}`;
const mac = (body: Buffer, secret = SECRET) => createHmac('sha256', secret).update(body).digest();
const none = { authorization: undefined, signature: undefined };

describe("Infobip's webhook authentication", () => {
  it('accepts the webhook secret as the Basic password, whatever the username', () => {
    expect(verifyInfobipRequest(SECRET, { ...none, authorization: basic('medrev', SECRET) }, BODY)).toBe(true);
    expect(verifyInfobipRequest(SECRET, { ...none, authorization: basic('infobip', SECRET) }, BODY)).toBe(true);
  });

  it("accepts the body's HMAC-SHA256 under the secret in X-Hub-Signature, as hex or base64, with or without sha256=", () => {
    for (const signature of [mac(BODY).toString('hex'), mac(BODY).toString('hex').toUpperCase(), `sha256=${mac(BODY).toString('hex')}`, mac(BODY).toString('base64')]) {
      expect(verifyInfobipRequest(SECRET, { ...none, signature }, BODY), signature).toBe(true);
    }
  });

  it('refuses a wrong password, a missing header, another secret, a changed body, and a short secret', () => {
    const changed = Buffer.from(BODY.toString('utf8').replace('Hi', 'Ho'), 'utf8');
    const refusals = [
      verifyInfobipRequest(SECRET, { ...none, authorization: basic('medrev', `${SECRET}x`) }, BODY),
      verifyInfobipRequest(SECRET, { ...none, authorization: basic('medrev', '') }, BODY),
      verifyInfobipRequest(SECRET, { ...none, authorization: `Bearer ${SECRET}` }, BODY),
      verifyInfobipRequest(SECRET, none, BODY),
      verifyInfobipRequest(SECRET, { ...none, signature: mac(BODY, 'another-secret-of-length-20').toString('hex') }, BODY),
      verifyInfobipRequest(SECRET, { ...none, signature: mac(BODY).toString('hex') }, changed),
      verifyInfobipRequest(SECRET, { ...none, signature: '' }, BODY),
      verifyInfobipRequest(null, { ...none, authorization: basic('medrev', SECRET) }, BODY),
      // Below 16 characters a secret authenticates nothing, even when it matches.
      verifyInfobipRequest('short-secret', { ...none, authorization: basic('medrev', 'short-secret') }, BODY),
    ];
    expect(refusals).toEqual(refusals.map(() => false));
  });
});
