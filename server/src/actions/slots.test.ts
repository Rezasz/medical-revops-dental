import { createHmac, hkdfSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { signSlot, slotKey, slotLabel, verifySlot, whenLabel, type SignedSlot } from './slots.js';

const SETTINGS_KEY = Buffer.alloc(32, 0x5a);
const OTHER_SETTINGS_KEY = Buffer.alloc(32, 0x33);
const NOW = Date.parse('2026-11-10T17:00:00Z');
const CONVERSATION = 41;

const slot = (over: Partial<SignedSlot> = {}): SignedSlot => ({
  v: 1,
  conversation_id: CONVERSATION,
  type: 'prophy',
  date: '2026-11-17',
  start: '09:00',
  end: '10:00',
  provider_id: 'prov_h1',
  operatory_id: 'op_hyg',
  block_id: 'blk_2026-11-17_6',
  expires_ms: NOW + 30 * 60_000,
  ...over,
});

const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64url');
const fromB64 = (s: string): string => Buffer.from(s, 'base64url').toString('utf8');

describe('signed slots', () => {
  it('a slot id round-trips and binds its conversation and type', () => {
    const key = slotKey(SETTINGS_KEY);
    expect(key).toHaveLength(32);
    // HKDF-SHA256 with info slot-signing: never the settings key itself, and not the same as for any other use.
    expect(key.equals(Buffer.from(hkdfSync('sha256', SETTINGS_KEY, Buffer.alloc(0), 'slot-signing', 32)))).toBe(true);
    expect(key.equals(SETTINGS_KEY)).toBe(false);
    expect(slotKey(SETTINGS_KEY).equals(key)).toBe(true);

    const s = slot();
    const id = signSlot(key, s);
    expect(id).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(verifySlot(key, id, CONVERSATION, NOW)).toEqual(s);

    // The payload is the canonical JSON of the slot, and its type is what verification hands back.
    const [payload] = id.split('.');
    expect(JSON.parse(fromB64(payload!))).toEqual(s);
    const crown = signSlot(key, slot({ type: 'crown_prep' }));
    expect(verifySlot(key, crown, CONVERSATION, NOW)?.type).toBe('crown_prep');
    expect(crown).not.toBe(id);

    // Bound to its conversation: the same id read for another one is nothing.
    expect(verifySlot(key, id, CONVERSATION + 1, NOW)).toBeNull();
  });

  it('a tampered, expired or foreign slot id is refused the same way', () => {
    const key = slotKey(SETTINGS_KEY);
    const s = slot();
    const id = signSlot(key, s);
    const [payload, sig] = id.split('.') as [string, string];
    expect(verifySlot(key, id, CONVERSATION, NOW)).not.toBeNull();

    const resigned = (body: string): string => `${b64(body)}.${createHmac('sha256', key).update(body).digest('base64url')}`;
    const flip = (text: string, at: number): string => text.slice(0, at) + (text[at] === 'A' ? 'B' : 'A') + text.slice(at + 1);
    const refused: Record<string, [string, number, number]> = {
      // another type (or time) under the original signature
      'type changed': [`${b64(JSON.stringify({ ...s, type: 'crown_prep' }))}.${sig}`, CONVERSATION, NOW],
      'time changed': [`${b64(JSON.stringify({ ...s, start: '09:15' }))}.${sig}`, CONVERSATION, NOW],
      'conversation changed': [`${b64(JSON.stringify({ ...s, conversation_id: 42 }))}.${sig}`, 42, NOW],
      'signature flipped': [`${payload}.${flip(sig, 3)}`, CONVERSATION, NOW],
      'signature cut short': [`${payload}.${sig.slice(0, 20)}`, CONVERSATION, NOW],
      'signature missing': [`${payload}.`, CONVERSATION, NOW],
      'payload only': [payload, CONVERSATION, NOW],
      'three parts': [`${id}.${sig}`, CONVERSATION, NOW],
      'signed with another key': [signSlot(slotKey(OTHER_SETTINGS_KEY), s), CONVERSATION, NOW],
      'signed with the settings key itself': [signSlot(SETTINGS_KEY, s), CONVERSATION, NOW],
      expired: [id, CONVERSATION, s.expires_ms],
      'long expired': [id, CONVERSATION, s.expires_ms + 86_400_000],
      foreign: [id, CONVERSATION + 7, NOW],
      empty: ['', CONVERSATION, NOW],
      garbage: ['not a slot id', CONVERSATION, NOW],
      huge: [`${'A'.repeat(5000)}.${sig}`, CONVERSATION, NOW],
      // signed properly, but not a slot: an extra field, a wrong version, keys out of order
      'extra field': [resigned(JSON.stringify({ ...s, patient_id: 'pat_1' })), CONVERSATION, NOW],
      'wrong version': [resigned(JSON.stringify({ ...s, v: 2 })), CONVERSATION, NOW],
      'not canonical': [resigned(JSON.stringify(Object.fromEntries(Object.entries(s).reverse()))), CONVERSATION, NOW],
    };
    const answers = Object.fromEntries(Object.entries(refused).map(([name, [text, conv, at]]) => [name, verifySlot(key, text, conv, at)]));
    expect(answers).toEqual(Object.fromEntries(Object.keys(refused).map((name) => [name, null])));
    // The last moment before expiry still verifies, so "expired" above is the expiry and nothing else.
    expect(verifySlot(key, id, CONVERSATION, s.expires_ms - 1)).toEqual(s);
  });

  it("a slot signed for an unsaved subject's negative id verifies for that id only, and id 0 is refused", () => {
    const key = slotKey(SETTINGS_KEY);
    // FD-34's Playground: a dry subject nobody saved carries the negative session id.
    const twin = slot({ conversation_id: -1 });
    const id = signSlot(key, twin);
    expect(verifySlot(key, id, -1, NOW)).toEqual(twin);
    expect(verifySlot(key, id, 1, NOW)).toBeNull();
    expect(verifySlot(key, id, CONVERSATION, NOW)).toBeNull();

    // Signed properly, but for no conversation at all.
    const resigned = (body: string): string => `${b64(body)}.${createHmac('sha256', key).update(body).digest('base64url')}`;
    expect(verifySlot(key, resigned(JSON.stringify(slot({ conversation_id: 0 }))), 0, NOW)).toBeNull();
  });

  it('slot labels in English and Spanish', () => {
    // 2026-11-17 is a Tuesday, 2026-11-21 a Saturday, 2027-01-03 a Sunday.
    expect(slotLabel({ date: '2026-11-17', start: '09:00' }, 'Dr. Vale')).toBe('Tue, Nov 17 at 9:00 AM with Dr. Vale');
    expect(slotLabel({ date: '2026-11-17', start: '09:00' }, 'Dr. Vale', 'es')).toBe('mar 17 nov a las 9:00 a. m. con Dr. Vale');
    expect(slotLabel({ date: '2026-11-17', start: '13:30' }, 'Sam Orrin')).toBe('Tue, Nov 17 at 1:30 PM with Sam Orrin');
    expect(slotLabel({ date: '2026-11-17', start: '13:30' }, 'Sam Orrin', 'es')).toBe('mar 17 nov a la 1:30 p. m. con Sam Orrin');
    expect(whenLabel({ date: '2026-11-21', start: '12:00' })).toBe('Sat, Nov 21 at 12:00 PM');
    expect(whenLabel({ date: '2026-11-21', start: '12:00' }, 'es')).toBe('sáb 21 nov a las 12:00 p. m.');
    expect(whenLabel({ date: '2027-01-03', start: '07:45' })).toBe('Sun, Jan 3 at 7:45 AM');
    expect(whenLabel({ date: '2027-01-03', start: '07:45' }, 'es')).toBe('dom 3 ene a las 7:45 a. m.');
    expect(whenLabel({ date: '2026-09-02', start: '16:15' }, 'es')).toBe('mié 2 sept a las 4:15 p. m.');
    // Every month and weekday comes from the fixed tables.
    const months = Array.from({ length: 12 }, (_, m) => whenLabel({ date: `2026-${String(m + 1).padStart(2, '0')}-01`, start: '10:00' }).split(' ')[1]);
    expect(months).toEqual(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']);
    const days = Array.from({ length: 7 }, (_, d) => whenLabel({ date: `2026-11-${String(15 + d).padStart(2, '0')}`, start: '10:00' }, 'es').split(' ')[0]);
    expect(days).toEqual(['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb']);
  });
});
