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
 * out. Scanning for the name, not for shapes of use, catches every shape that writes it (a typed, nested or parameter
 * destructuring, a constant key in brackets, Reflect.get); the price is that every place that defines it is named.
 * A name built at run time ('send' + 'ToNumber') or written with escapes is out of scope by design: the scans catch
 * mistakes in our own code, not evasion.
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
// defines sendToNumber, wa/index.ts hands it on), and one that only ever writes to staff, never to a patient. Every
// other WhatsApp message goes through the gate and the provider.
const SENDS_TO_NUMBER = (file: string): boolean =>
  file.startsWith(`channels${sep}`) ||
  file.startsWith(`wa${sep}`) ||
  [
    // a staff member's sign-in PIN, to their own number
    path('auth', 'pins.ts'),
  ].includes(file);

// Every other place that defines sendToNumber. Only the exact text is excused; the rest of its file is still scanned.
const SEND_TO_NUMBER_DEFINITIONS: Definition[] = [
  // the WaSender interface the sender implements
  { file: path('contracts', 'whatsapp.ts'), text: 'sendToNumber(phone: string, text: string): Promise<SendResult>;' },
  // createStubServices' unlinked sender, replaced by the real one at start-up
  { file: 'app.ts', text: "sendToNumber: async () => ({ ok: false, error: 'not_linked' })" },
];
const sendsToNumber = (text: string, definitions: readonly string[] = []): boolean => names('sendToNumber', text, definitions);

/** Source texts by path relative to server/src: the repo's, or a test's in-memory folder. */
type Sources = ReadonlyMap<string, string>;

const readSources = (): Sources => new Map(sources(SRC).map((f) => [relative(SRC, f), readFileSync(f, 'utf8')]));

// The one file that builds providers, so the one file that may import their modules.
const REGISTRY = path('channels', 'registry.ts');

const isTest = (file: string): boolean => /\.test\.[a-z]+$/.test(file);

// An exported create…Provider function: declared, assigned or named in an export list. A list re-exported from another
// module does not make a provider module: it is an import, which the scan below judges.
const PROVIDER_FACTORY =
  /\bexport\s+(?:(?:async\s+)?function\s*\*?\s*|(?:const|let|var)\s+)create\w*Provider\b|\bexport\s*\{[^}]*\bcreate\w*Provider\b[^}]*\}(?!\s*from\b)/;

/** The provider modules: non-test files under channels/ that export a create…Provider function. */
function providerModules(src: Sources): string[] {
  return [...src]
    .filter(([f, text]) => f.startsWith(`channels${sep}`) && !isTest(f) && PROVIDER_FACTORY.test(text))
    .map(([f]) => f)
    .sort();
}

// `import … from` and `export … from` (type-only too; the clause holds no quote, semicolon, parenthesis or `=`, so it
// cannot run on into the next statement), a bare `import '…'`, and `import('…')` with a literal. Group 1 is the keyword,
// group 3 the specifier. An import written in a comment counts too: the scan errs towards flagging.
const IMPORT_FORMS = [
  /\b(import|export)\s+[^'"`;()=]*?\bfrom\s*(['"])([^'"\n]+)\2/g,
  /\b(import)\s*(['"])([^'"\n]+)\2/g,
  /\b(import)\s*\(\s*(['"`])([^'"`$\n]+)\2\s*\)/g,
];

/** A module's path without its extension, so `./whatsapp.js`, `./whatsapp` and whatsapp.ts are one module. */
const moduleOf = (file: string): string => file.replace(/\.[cm]?[jt]s$/, '');

/** The modules a file imports or re-exports, by relative specifier, resolved against the file's folder. */
function importsOf(file: string, text: string): { keyword: string; module: string }[] {
  return IMPORT_FORMS.flatMap((form) =>
    [...text.matchAll(form)].flatMap(([, keyword = '', , specifier = '']) =>
      specifier.startsWith('.') ? [{ keyword, module: moduleOf(join(dirname(file), specifier)) }] : [],
    ),
  );
}

/**
 * The non-test files that import a provider module. Excepted: the registry's imports (not a re-export, which would hand
 * a provider on), and one provider module's import from another (mockEmail's postToMockProvider from mockSms).
 */
function providerImporters(src: Sources): string[] {
  const providers = providerModules(src);
  const modules = new Set(providers.map(moduleOf));
  return [...src]
    .filter(([f]) => !isTest(f) && !providers.includes(f))
    .filter(([f, text]) => importsOf(f, text).some((i) => modules.has(i.module) && !(f === REGISTRY && i.keyword === 'import')))
    .map(([f]) => f)
    .sort();
}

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

  it('provider modules are found, not listed', () => {
    expect(providerModules(readSources())).toEqual(
      expect.arrayContaining([path('channels', 'mockEmail.ts'), path('channels', 'mockSms.ts'), path('channels', 'whatsapp.ts')]),
    );

    // An invented fax channel: its module is found the day it is added, with no list to update.
    const folder: Sources = new Map([
      [path('channels', 'fax.ts'), "export function createFaxProvider(o: FaxOptions): ChannelProvider {\n  return { channel: 'fax', integrationId: o.id, send: async () => ({ ok: true }) };\n}\n"],
      [path('channels', 'pager.ts'), 'export async function createPagerProvider(): Promise<ChannelProvider> {\n  return pager;\n}\n'],
      [path('channels', 'relay.ts'), 'function createRelayProvider(): ChannelProvider {\n  return relay;\n}\nexport { createRelayProvider };\n'],
      [path('channels', 'types.ts'), 'export interface ChannelProvider {\n  send(to: string): Promise<SendOutcome>;\n}\n'],
      [path('channels', 'index.ts'), "export { createFaxProvider } from './fax.js';\n"],
      [path('channels', 'fax.test.ts'), 'export function createTestFaxProvider() {}\n'],
      [path('integrations', 'providers.ts'), 'export function createIntegrationProvider() {}\n'],
    ]);
    expect(providerModules(folder)).toEqual([path('channels', 'fax.ts'), path('channels', 'pager.ts'), path('channels', 'relay.ts')]);
    // The re-export is not a provider module but an importer of one.
    expect(providerImporters(folder)).toEqual([path('channels', 'index.ts')]);
  });

  it('only the channel registry imports a provider module', () => {
    // The scan on an in-memory folder: a route that takes the WhatsApp factory, in each form, is flagged.
    const registry =
      "import { createMockEmailProvider } from './mockEmail.js';\nimport { createMockSmsProvider } from './mockSms.js';\nimport { createWhatsAppProvider } from './whatsapp.js';\n";
    const providers: [string, string][] = [
      [path('channels', 'whatsapp.ts'), 'export function createWhatsAppProvider(deps: Deps, id: number): ChannelProvider {}\n'],
      [path('channels', 'mockSms.ts'), 'export async function postToMockProvider() {}\nexport function createMockSmsProvider() {}\n'],
      [path('channels', 'mockEmail.ts'), "import { postToMockProvider, type MockProviderOptions } from './mockSms.js';\nexport function createMockEmailProvider() {}\n"],
      [REGISTRY, registry],
      [path('routes', 'index.ts'), "import { whatsappRoutes } from './whatsapp.js';\n"],
      [path('routes', 'whatsapp.ts'), "import { createChannelRegistry } from '../channels/registry.js';\n"],
      [path('channels', 'whatsapp.test.ts'), "import { createWhatsAppProvider } from './whatsapp.js';\n"],
    ];
    const route = path('routes', 'gate.ts');
    for (const use of [
      "import { createWhatsAppProvider } from '../channels/whatsapp.js';\ncreateWhatsAppProvider(deps, 0).send(to, content);",
      "import {\n  type ChannelProvider,\n  createWhatsAppProvider,\n} from '../channels/whatsapp.js';",
      "import * as wa from '../channels/whatsapp';",
      "import type { ChannelProvider } from '../channels/whatsapp.js';",
      "export { createWhatsAppProvider } from '../channels/whatsapp.js';",
      "export * from '../channels/whatsapp.js';",
      "const { createWhatsAppProvider } = await import('../channels/whatsapp.js');",
      'const wa = await import(`../channels/whatsapp.js`);',
      "import '../channels/whatsapp.js';",
    ]) {
      expect.soft(providerImporters(new Map([...providers, [route, use]])), use).toEqual([route]);
    }
    // The registry, mockEmail's helper from mockSms, a route named like a provider, the registry's importers and the
    // tests pass.
    expect(providerImporters(new Map(providers))).toEqual([]);
    // The registry may import the providers, but not hand them on.
    const reexport = "export { createWhatsAppProvider } from './whatsapp.js';\n";
    expect(providerImporters(new Map([...providers, [REGISTRY, `${registry}${reexport}`]]))).toEqual([REGISTRY]);
    // Another file under channels/ is no provider module: it may not import one either.
    const webhooks = path('channels', 'webhooks.ts');
    expect(providerImporters(new Map([...providers, [webhooks, "import { CHANNEL_SEND_TIMEOUT_MS } from './mockSms.js';"]]))).toEqual([webhooks]);

    // The repo. Asserted first, so a moved registry or provider cannot make the scan pass on nothing.
    const repo = readSources();
    expect(repo.size).toBeGreaterThan(100);
    expect(providerImporters(new Map([...repo, [route, "import { createWhatsAppProvider } from '../channels/whatsapp.js';"]]))).toEqual([route]);
    expect(providerImporters(new Map([...repo, [REGISTRY, `${repo.get(REGISTRY) ?? ''}${reexport}`]]))).toEqual([REGISTRY]);
    expect(providerImporters(repo)).toEqual([]);
  });

  it("the opt-out confirmation's exception is the opt-out handler's alone", () => {
    // sendOptOutConfirmation lets one message through to an opted-out address: only the handler may call it.
    const users = sources(SRC)
      .map((f) => relative(SRC, f))
      .filter((f) => /\bsendOptOutConfirmation\b/.test(readFileSync(join(SRC, f), 'utf8')));
    expect(users.sort()).toEqual([join('gate', 'gate.ts'), join('gate', 'optOut.ts')]);
  });
});
