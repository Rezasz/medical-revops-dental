import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Every source file under server/src, read now, so a file added later is scanned too. */
function sources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sources(path));
    else if (/\.(ts|mts|js|mjs)$/.test(entry.name) && !/\.test\.[a-z]+$/.test(entry.name)) out.push(path);
  }
  return out;
}

const path = (...parts: string[]): string => parts.join(sep);

/** Text that defines a token rather than using it: taken out of its file, once, before the rest is scanned. */
interface Definition {
  file: string;
  text: string;
}
const definitionsIn = (defs: readonly Definition[], file: string): string[] => defs.filter((d) => d.file === file).map((d) => d.text);

/**
 * Whether the token appears anywhere in the text, string literals and comments included, once each definition is taken
 * out. Scanning for the name, not for shapes of use, leaves no shape to slip past (a typed, nested or parameter
 * destructuring, a constant key in brackets, Reflect.get); the price is that every place that defines it is named.
 */
function names(token: string, text: string, definitions: readonly string[]): boolean {
  const rest = definitions.reduce((t, d) => t.replace(d, ''), text);
  return new RegExp(`\\b${token}\\b`).test(rest);
}

// The files that may reach for a provider: the gate sends through one; the registry builds them (and declares
// ChannelRegistry.forChannel); the webhook reads a provider's identity to verify a status and never sends.
const ALLOWED = [path('gate', 'gate.ts'), path('channels', 'registry.ts'), path('channels', 'webhooks.ts')];

// Every other place that defines forChannel. Only the exact text is excused; the rest of its file is still scanned.
const FOR_CHANNEL_DEFINITIONS: Definition[] = [
  // createStubServices' empty registry, replaced by the real one at start-up
  { file: 'app.ts', text: 'forChannel: () => null' },
  // the gate race test's worker thread: a stub registry that offers only the test's SMS provider
  { file: path('gate', 'race.worker.mjs'), text: "forChannel: (c) => (c === 'sms' ? provider : null)" },
];
const asksForProvider = (text: string, definitions: readonly string[] = []): boolean => names('forChannel', text, definitions);

// The files that may send to a WhatsApp number directly: the WhatsApp provider and the sender itself (wa/sender.ts
// defines sendToNumber, wa/index.ts hands it on), and three that only ever write to staff, never to a patient. Every
// other WhatsApp message goes through the gate and the provider.
const SENDS_TO_NUMBER = (file: string): boolean =>
  file.startsWith(`channels${sep}`) ||
  file.startsWith(`wa${sep}`) ||
  [
    // a staff member's sign-in PIN, to their own number
    path('auth', 'pins.ts'),
    // alerts to a staff member and the admin, until FD-92 deletes the leads core
    path('handover', 'index.ts'),
    // the leads AI's alerts to ADMIN_MOBILE, until FD-92 deletes the leads core
    path('ai', 'engine.ts'),
  ].includes(file);

// Every other place that defines sendToNumber. Only the exact text is excused; the rest of its file is still scanned.
const SEND_TO_NUMBER_DEFINITIONS: Definition[] = [
  // the WaSender interface the sender implements
  { file: path('contracts', 'whatsapp.ts'), text: 'sendToNumber(phone: string, text: string): Promise<SendResult>;' },
  // createStubServices' unlinked sender, replaced by the real one at start-up
  { file: 'app.ts', text: "sendToNumber: async () => ({ ok: false, error: 'not_linked' })" },
];
const sendsToNumber = (text: string, definitions: readonly string[] = []): boolean => names('sendToNumber', text, definitions);

describe('the one send path', () => {
  it('the scan sees every way of sending to a number', () => {
    for (const use of [
      'deps.waSender.sendToNumber(phone, text)',
      'deps.waSender.sendToNumber?.(phone, text)',
      'deps.waSender?.sendToNumber(phone, text)',
      "deps.waSender['sendToNumber'](phone, text)",
      'deps.waSender[`sendToNumber`]',
      'const { sendToNumber } = deps.waSender;',
      'const { status, sendToNumber: send } = deps.waSender;',
      'const send = deps.waSender.sendToNumber; send(phone, text)',
      'deps.waSender.sendToNumber.call(deps.waSender, phone, text)',
      'const { sendToNumber }: WaSender = deps.waSender;',
      'const { waSender: { sendToNumber } } = deps;',
      'const go = ({ sendToNumber }: WaSender) => sendToNumber(phone, text); go(deps.waSender);',
      "const k = 'sendToNumber' as const; deps.waSender[k](phone, text);",
      "Reflect.get(deps.waSender, 'sendToNumber')(phone, text);",
    ]) {
      expect.soft(sendsToNumber(use), use).toBe(true);
    }
    // A stub sender is flagged until its definition is named; then only that text is excused, once.
    const stub = "const waSender: WaSender = { sendToNumber: async () => ({ ok: false, error: 'not_linked' }) };";
    const def = "sendToNumber: async () => ({ ok: false, error: 'not_linked' })";
    expect(sendsToNumber(stub)).toBe(true);
    expect(sendsToNumber(stub, [def])).toBe(false);
    expect(sendsToNumber(`${stub}\nawait waSender.sendToNumber(phone, text);`, [def])).toBe(true);
    expect(sendsToNumber(`${stub}\n${stub}`, [def])).toBe(true);
  });

  it('no route or service sends to a WhatsApp number past the gate', () => {
    // Asserted first, so a moved provider cannot make the scan pass on nothing.
    expect(sendsToNumber(readFileSync(join(SRC, 'channels', 'whatsapp.ts'), 'utf8'))).toBe(true);

    const files = sources(SRC).map((f) => relative(SRC, f));
    expect(files.length).toBeGreaterThan(100);
    const senders = files
      .filter((f) => !SENDS_TO_NUMBER(f))
      .filter((f) => sendsToNumber(readFileSync(join(SRC, f), 'utf8'), definitionsIn(SEND_TO_NUMBER_DEFINITIONS, f)));
    expect(senders).toEqual([]);
  });

  it('the scan sees every way of asking for a provider', () => {
    for (const use of [
      "deps.channels.forChannel('sms')",
      "deps.channels.forChannel?.('sms')",
      "deps.channels?.forChannel('sms')",
      "deps.channels['forChannel']('sms')",
      'deps.channels[`forChannel`]',
      'const { forChannel } = deps.channels;',
      'const { reload, forChannel: get } = deps.channels;',
      "const get = deps.channels.forChannel; get('sms')",
      "deps.channels.forChannel.call(deps.channels, 'sms')",
      'const { forChannel }: ChannelRegistry = deps.channels;',
      'const { channels: { forChannel } } = deps;',
      "const pick = ({ forChannel }: ChannelRegistry) => forChannel('sms'); pick(deps.channels);",
      "const k = 'forChannel' as const; deps.channels[k]('sms');",
      "Reflect.get(deps.channels, 'forChannel')('sms');",
    ]) {
      expect.soft(asksForProvider(use), use).toBe(true);
    }
    // A stub registry is flagged until its definition is named; then only that text is excused, once.
    const stub = 'const channels: ChannelRegistry = { forChannel: () => null, reload: () => {}, webhookSecret: () => null };';
    const def = 'forChannel: () => null';
    expect(asksForProvider(stub)).toBe(true);
    expect(asksForProvider(stub, [def])).toBe(false);
    expect(asksForProvider(`${stub}\nchannels.forChannel('sms');`, [def])).toBe(true);
    expect(asksForProvider(`${stub}\n${stub}`, [def])).toBe(true);
  });

  it('only the gate asks for a channel provider', () => {
    // Asserted first, so a moved or renamed gate cannot make the scan pass on nothing.
    expect(existsSync(join(SRC, 'gate', 'gate.ts'))).toBe(true);
    expect(asksForProvider(readFileSync(join(SRC, 'gate', 'gate.ts'), 'utf8'))).toBe(true);

    const files = sources(SRC);
    expect(files.length).toBeGreaterThan(100);
    const askers = files
      .map((f) => relative(SRC, f))
      .filter((f) => !ALLOWED.includes(f))
      .filter((f) => asksForProvider(readFileSync(join(SRC, f), 'utf8'), definitionsIn(FOR_CHANNEL_DEFINITIONS, f)));
    expect(askers).toEqual([]);
  });

  it('each named definition is still in its file, exactly once', () => {
    // A stale entry would excuse nothing today, but could excuse a use written to match it later.
    for (const d of [...FOR_CHANNEL_DEFINITIONS, ...SEND_TO_NUMBER_DEFINITIONS]) {
      expect(readFileSync(join(SRC, d.file), 'utf8').split(d.text).length - 1, `${d.file}: ${d.text}`).toBe(1);
    }
  });

  it("the opt-out confirmation's exception is the opt-out handler's alone", () => {
    // sendOptOutConfirmation lets one message through to an opted-out address: only the handler may call it.
    const users = sources(SRC)
      .map((f) => relative(SRC, f))
      .filter((f) => /\bsendOptOutConfirmation\b/.test(readFileSync(join(SRC, f), 'utf8')));
    expect(users.sort()).toEqual([join('gate', 'gate.ts'), join('gate', 'optOut.ts')]);
  });
});
