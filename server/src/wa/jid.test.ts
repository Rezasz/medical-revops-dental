import { describe, expect, it } from 'vitest';
import { chatKindOf, jidServer, phoneFromPnJid } from './jid.js';

describe('chatKindOf', () => {
  it.each([
    ['971501234567@s.whatsapp.net', 'user'],
    ['971501234567:12@s.whatsapp.net', 'user'],
    ['123456789012@lid', 'user'],
    ['120363040000000000@g.us', 'group'],
    ['status@broadcast', 'status'],
    ['1700000000@broadcast', 'broadcast'],
    ['120363000000000000@newsletter', 'newsletter'],
    ['something@call', 'other'],
    ['no-at-sign', 'other'],
    [undefined, 'other'],
  ] as const)('%s is %s', (jid, kind) => {
    expect(chatKindOf(jid)).toBe(kind);
  });
});

describe('phoneFromPnJid', () => {
  it('reads the number and drops the device suffix', () => {
    expect(phoneFromPnJid('971501234567@s.whatsapp.net')).toBe('+971501234567');
    expect(phoneFromPnJid('971501234567:12@s.whatsapp.net')).toBe('+971501234567');
  });
  // A jid's user part is always an international number, so a ten-digit one is not a US number by default.
  it.each([
    ['4792345678@s.whatsapp.net', '+4792345678'], // Norway
    ['6598765432@s.whatsapp.net', '+6598765432'], // Singapore
    ['6562345678@s.whatsapp.net', '+6562345678'], // Singapore
    ['16025550142@s.whatsapp.net', '+16025550142'], // US, with its country code
    ['16025550142:7@s.whatsapp.net', '+16025550142'],
    ['4792345678@c.us', '+4792345678'],
  ])('reads %s as the international number %s', (jid, expected) => {
    expect(phoneFromPnJid(jid)).toBe(expected);
  });
  it('never turns a LID, group or garbage into a phone', () => {
    expect(phoneFromPnJid('123456789012@lid')).toBeNull();
    expect(phoneFromPnJid('120363040000000000@g.us')).toBeNull();
    expect(phoneFromPnJid('abc@s.whatsapp.net')).toBeNull();
    expect(phoneFromPnJid(undefined)).toBeNull();
  });
});

describe('jidServer', () => {
  it('returns only the server part', () => {
    expect(jidServer('123456789012@lid')).toBe('lid');
    expect(jidServer('nonsense')).toBe('unknown');
  });
});
