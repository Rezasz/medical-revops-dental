import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { twilioSignature, verifyTwilioSignature } from './twilioSignature.js';

// An invented token and the provisional inbound form (test/fixtures/twilio/README.md).
const TOKEN = 'f00dfeedf00dfeedf00dfeedf00dfeed';
const OTHER_TOKEN = 'beadbeadbeadbeadbeadbeadbeadbead';
const URL_ = 'https://medrev.example.test/webhooks/twilio/sms';
const FORM = readFileSync(new URL('../../test/fixtures/twilio/inbound-sms.form', import.meta.url), 'utf8');
const params = (form = FORM): [string, string][] => [...new URLSearchParams(form).entries()];

describe('the Twilio signature', () => {
  it('is the base64 HMAC-SHA1 of the URL and each parameter name and value, sorted by name', () => {
    const p = params();
    const text = URL_ + [...p].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => k + v).join('');
    expect(twilioSignature(TOKEN, URL_, p)).toBe(createHmac('sha1', TOKEN).update(text).digest('base64'));
    // The order the form arrived in does not matter.
    expect(twilioSignature(TOKEN, URL_, [...p].reverse())).toBe(twilioSignature(TOKEN, URL_, p));
  });

  it('accepts a valid request', () => {
    const sig = twilioSignature(TOKEN, URL_, params());
    expect(verifyTwilioSignature(TOKEN, sig, URL_, params())).toBe(true);
    // Twilio may sign the URL with or without the https default port.
    const withPort = 'https://medrev.example.test:443/webhooks/twilio/sms';
    expect(verifyTwilioSignature(TOKEN, twilioSignature(TOKEN, withPort, params()), URL_, params())).toBe(true);
    expect(verifyTwilioSignature(TOKEN, sig, withPort, params())).toBe(true);
  });

  it('refuses one changed parameter', () => {
    const sig = twilioSignature(TOKEN, URL_, params());
    const changed = params().map(([k, v]): [string, string] => [k, k === 'Body' ? `${v}!` : v]);
    expect(verifyTwilioSignature(TOKEN, sig, URL_, changed)).toBe(false);
    // An added parameter too.
    expect(verifyTwilioSignature(TOKEN, sig, URL_, [...params(), ['NumMedia', '1']])).toBe(false);
  });

  it('refuses a wrong URL', () => {
    const sig = twilioSignature(TOKEN, URL_, params());
    for (const url of ['https://medrev.example.test/webhooks/twilio/sms/status', 'http://medrev.example.test/webhooks/twilio/sms', 'https://other.example.test/webhooks/twilio/sms', `${URL_}?x=1`]) {
      expect(verifyTwilioSignature(TOKEN, sig, url, params()), url).toBe(false);
    }
  });

  it('refuses a missing header', () => {
    expect(verifyTwilioSignature(TOKEN, undefined, URL_, params())).toBe(false);
    expect(verifyTwilioSignature(TOKEN, '', URL_, params())).toBe(false);
  });

  it('refuses a signature made with another token', () => {
    expect(verifyTwilioSignature(TOKEN, twilioSignature(OTHER_TOKEN, URL_, params()), URL_, params())).toBe(false);
    // And no token at all verifies nothing.
    expect(verifyTwilioSignature('', twilioSignature('', URL_, params()), URL_, params())).toBe(false);
  });
});
