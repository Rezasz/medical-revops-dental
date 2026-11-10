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

// Whitespace or a comment, between the parts of an export.
const GAP = String.raw`(?:\s|/\*[\s\S]*?\*/|//[^\n]*)`;

// An exported create…Provider function: declared, assigned, default-exported or named in an export list, with comments
// allowed between the parts. A list re-exported from another module does not make a provider module: it is an import,
// which the scan below judges.
const PROVIDER_FACTORY = new RegExp(
  [
    String.raw`\bexport${GAP}+(?:async${GAP}+)?function${GAP}*\*?${GAP}*create\w*Provider\b`,
    String.raw`\bexport${GAP}+(?:const|let|var)${GAP}+create\w*Provider\b`,
    String.raw`\bexport${GAP}+default${GAP}+(?:async${GAP}+)?(?:function${GAP}*\*?${GAP}*)?create\w*Provider\b`,
    String.raw`\bexport${GAP}*\{[^}]*\bcreate\w*Provider\b[^}]*\}(?!${GAP}*from\b)`,
  ].join('|'),
);

/** The provider modules: non-test files under channels/ that export a create…Provider function. */
function providerModules(src: Sources): string[] {
  return [...src]
    .filter(([f, text]) => f.startsWith(`channels${sep}`) && !isTest(f) && PROVIDER_FACTORY.test(text))
    .map(([f]) => f)
    .sort();
}

/**
 * A relative specifier: a string literal ('…', "…", or `…`) that starts with ./ or ../, wherever it stands. No keyword
 * is needed before it, so an import with a comment between its parts or no spaces, createRequire(…)('…'), and a
 * specifier kept in a constant or written in a comment are all flagged: the scan errs towards flagging. Comments are
 * not blanked first, and the opening quote must be followed by ./ or ../, so a comment's apostrophe opens no string.
 * Out of scope by design, as for the name scans above: a specifier built at run time ('../channels/' + 'whatsapp.js',
 * a `${}` template), written with escapes, given as new URL(…, import.meta.url) or as a file:// path. There are no path
 * aliases (no `paths` in tsconfig, no `imports` in package.json).
 */
const RELATIVE_SPECIFIER = /(['"`])(\.\.?\/[^'"`\n]*)(?=\1)/g;

// What may stand before a provider's specifier in the registry: a static import that starts its line, or `import(`.
// Anything else there is flagged: a re-export or `export *` in any spacing, createRequire, a comment before the import.
const REGISTRY_IMPORT = /(?:^|[;\n])[ \t]*import\s*(?:type\s+)?(?:[\w$]+\s*,\s*)?(?:\{[^}]*\}|\*\s*as\s+[\w$]+|[\w$]+)\s*from\s*$|\bimport\s*\(\s*$/;

/** A module's path without its extension, so `./whatsapp.js`, `./whatsapp` and whatsapp.ts are one module. */
const moduleOf = (file: string): string => file.replace(/\.[cm]?[jt]s$/, '');

/** The modules a file names by relative specifier, resolved against its folder, and which are registry imports. */
function specifiersOf(file: string, text: string): { module: string; registryImport: boolean }[] {
  return [...text.matchAll(RELATIVE_SPECIFIER)].map((m) => ({
    module: moduleOf(join(dirname(file), (m[2] ?? '').replace(/[?#].*$/, ''))),
    registryImport: file === REGISTRY && REGISTRY_IMPORT.test(text.slice(0, m.index)),
  }));
}

/**
 * The non-test files that name a provider module. Excepted: the registry's imports, and one provider module's import
 * from another (mockEmail's postToMockProvider from mockSms). A re-export from the registry is caught here; an alias or
 * a wrapper the registry exports (`export const waFactory = createWhatsAppProvider`) is not, so its exports are listed.
 */
function providerImporters(src: Sources): string[] {
  const providers = providerModules(src);
  const modules = new Set(providers.map(moduleOf));
  return [...src]
    .filter(([f]) => !isTest(f) && !providers.includes(f))
    .filter(([f, text]) => specifiersOf(f, text).some((s) => modules.has(s.module) && !s.registryImport))
    .map(([f]) => f)
    .sort();
}

// The registry's exports, each reviewed: none hands out a provider, so forChannel stays the only way to one. A new
// export fails "the channel registry's exports are listed" until a reviewer adds it here.
const REGISTRY_EXPORTS: readonly string[] = [
  'ChannelRegistry', // a type: forChannel (the gate's way to a provider), reload, webhookSecret (a secret, no provider)
  'ChannelRegistryDeps', // a type: what the registry reads from deps
  'createChannelRegistry', // the registry object; the providers stay in its closure
  'mockEmailTester', // an account check, GET /email/v1/account, that sends nothing
  'mockSmsTester', // an account check, GET /sms/v1/account, that sends nothing
];

// The export forms, each tried where `export` stands: a default export, `export *`, an export list, a declaration.
const EXPORT_DEFAULT = new RegExp(String.raw`export${GAP}+default\b`, 'y');
const EXPORT_STAR = new RegExp(String.raw`export${GAP}*(?:type${GAP}*)?\*(?:${GAP}*as${GAP}+([\w$]+))?`, 'y');
const EXPORT_LIST = new RegExp(String.raw`export${GAP}*(?:type${GAP}*)?\{([^}]*)\}`, 'y');
const EXPORT_DECLARATION = new RegExp(
  String.raw`export${GAP}+(?:declare${GAP}+)?(?:abstract${GAP}+)?(?:async${GAP}+)?` +
    String.raw`(?:function${GAP}*\*?${GAP}*|(?:class|interface|type|enum|const${GAP}+enum|namespace|module)${GAP}+|(const|let|var)${GAP}+)([\w$]+)`,
  'y',
);
const EXPORT_LIST_ITEM = /^(?:type\s+)?([\w$]+)(?:\s+as\s+([\w$]+))?$/;

/** Whether a const, let or var statement has a second declarator: a comma outside brackets and strings, before `;`. */
function declaresMore(text: string, from: number): boolean {
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    const c = text.charAt(i);
    if (c === "'" || c === '"' || c === '`') {
      const end = text.indexOf(c, i + 1);
      if (end < 0) return true;
      i = end;
    } else if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
    else if (depth <= 0 && c === ';') return false;
    else if (depth <= 0 && c === ',') return true;
  }
  return true;
}

/**
 * Every name the text exports, in order: `default`, `*` for a bare `export *`, and `?` for an `export` it cannot name
 * (a destructuring, `export =`, a second declarator or a generic's comma it cannot place, the word in a comment), so it
 * fails closed.
 */
function exportedNames(text: string): string[] {
  const at = (form: RegExp, index: number): RegExpExecArray | null => {
    form.lastIndex = index;
    return form.exec(text);
  };
  return [...text.matchAll(/\bexport\b/g)].flatMap(({ index }) => {
    if (at(EXPORT_DEFAULT, index)) return ['default'];
    const star = at(EXPORT_STAR, index);
    if (star) return [star[1] ?? '*'];
    const list = at(EXPORT_LIST, index);
    if (list) {
      return (list[1] ?? '')
        .replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')
        .split(',')
        .map((item) => item.trim())
        .filter((item) => item !== '')
        .map((item) => {
          const m = EXPORT_LIST_ITEM.exec(item);
          return m ? (m[2] ?? m[1] ?? '?') : '?';
        });
    }
    const declaration = at(EXPORT_DECLARATION, index);
    if (!declaration) return ['?'];
    const name = declaration[2] ?? '?';
    return declaration[1] && declaresMore(text, index + declaration[0].length) ? [name, '?'] : [name];
  });
}

/** The registry's exports that are not on the list, and the listed ones it no longer has. */
function registryExports(text: string): { added: string[]; gone: string[] } {
  const names = exportedNames(text);
  return {
    added: names.filter((n) => !REGISTRY_EXPORTS.includes(n)),
    gone: REGISTRY_EXPORTS.filter((n) => !names.includes(n)),
  };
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
      [path('channels', 'telex.ts'), 'export default function createTelexProvider(o: TelexOptions): ChannelProvider {\n  return telex;\n}\n'],
      [path('channels', 'beeper.ts'), 'export default async function createBeeperProvider(): Promise<ChannelProvider> {\n  return beeper;\n}\n'],
      [path('channels', 'courier.ts'), 'function createCourierProvider(): ChannelProvider {\n  return courier;\n}\nexport default createCourierProvider;\n'],
      [path('channels', 'semaphore.ts'), 'export /* c */ function createSemaphoreProvider(): ChannelProvider {\n  return semaphore;\n}\n'],
      [path('channels', 'pigeon.ts'), 'export /* c */ const createPigeonProvider = (): ChannelProvider => pigeon;\n'],
      [path('channels', 'types.ts'), 'export interface ChannelProvider {\n  send(to: string): Promise<SendOutcome>;\n}\n'],
      [path('channels', 'index.ts'), "export { createFaxProvider } from './fax.js';\n"],
      [path('channels', 'fax.test.ts'), 'export function createTestFaxProvider() {}\n'],
      [path('integrations', 'providers.ts'), 'export function createIntegrationProvider() {}\n'],
    ]);
    expect(providerModules(folder)).toEqual(
      ['beeper.ts', 'courier.ts', 'fax.ts', 'pager.ts', 'pigeon.ts', 'relay.ts', 'semaphore.ts', 'telex.ts'].map((f) => path('channels', f)),
    );
    // The re-export is not a provider module but an importer of one.
    expect(providerImporters(folder)).toEqual([path('channels', 'index.ts')]);
    // A route that takes a default-exported factory is flagged.
    const route = path('routes', 'telex.ts');
    const telex = "import createTelexProvider from '../channels/telex.js';\ncreateTelexProvider(o).send(to, content);\n";
    expect(providerImporters(new Map([...folder, [route, telex]]))).toEqual([path('channels', 'index.ts'), route]);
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
      // A comment with a quote or a parenthesis, or a comment next to the specifier.
      "import {\n  // the provider's factory\n  createWhatsAppProvider,\n} from '../channels/whatsapp.js';",
      "import {\n  createWhatsAppProvider, // see FD-22 (the gap)\n} from '../channels/whatsapp.js';",
      "import { createWhatsAppProvider } from /* wa */ '../channels/whatsapp.js';",
      "export const wa = () => import(/* lazy */ '../channels/whatsapp.js');",
      // No spaces.
      "import{createWhatsAppProvider}from'../channels/whatsapp.js';",
      "import*as wa from'../channels/whatsapp.js';",
      "export*from'../channels/whatsapp.js';",
      // No import keyword before the specifier.
      "import { createRequire } from 'node:module';\nconst wa = createRequire(import.meta.url)('../channels/whatsapp.js');",
      'const spec = `../channels/whatsapp.js`;',
      // Double quotes.
      'import { createWhatsAppProvider } from "../channels/whatsapp.js";',
      // A `//` inside a string is not a comment.
      "const u = 'https://example.com/x';\nimport { createWhatsAppProvider } from '../channels/whatsapp.js';",
      "const u = 'https://example.com/x'; const wa = await import('../channels/whatsapp.js');",
      "const glob = 'src/**/*.ts';\nimport { createWhatsAppProvider } from '../channels/whatsapp.js';\nconst end = '*/';",
      // A query on the specifier loads the same file.
      "const wa = await import('../channels/whatsapp.js?v=1');",
      // An import written in a comment counts too.
      "// import { createWhatsAppProvider } from '../channels/whatsapp.js';",
    ]) {
      expect.soft(providerImporters(new Map([...providers, [route, use]])), use).toEqual([route]);
    }
    // The registry, mockEmail's helper from mockSms, a route named like a provider, the registry's importers and the
    // tests pass.
    expect(providerImporters(new Map(providers))).toEqual([]);
    // The registry may import the providers, statically or with import(…); any other use of a provider's specifier in
    // it is flagged, a re-export first of all.
    const reexport = "export { createWhatsAppProvider } from './whatsapp.js';\n";
    expect(providerImporters(new Map([...providers, [REGISTRY, `${registry}const wa = await import('./whatsapp.js');\n`]]))).toEqual([]);
    for (const use of [
      reexport,
      "export{createWhatsAppProvider}from'./whatsapp.js';",
      "export * from './whatsapp.js';",
      "export /* c */ * from './whatsapp.js';",
      "export * as wa from './whatsapp.js';",
      "// import\nexport * from './whatsapp.js';",
      "import { createRequire } from 'node:module';\nconst wa = createRequire(import.meta.url)('./whatsapp.js');",
    ]) {
      expect.soft(providerImporters(new Map([...providers, [REGISTRY, `${registry}${use}`]])), use).toEqual([REGISTRY]);
    }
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

  it("the channel registry's exports are listed, so a new one is reviewed", () => {
    expect(registryExports(readFileSync(join(SRC, REGISTRY), 'utf8'))).toEqual({ added: [], gone: [] });

    // In memory: the registry's five exports, then one more of each kind.
    const registry = [
      'export interface ChannelRegistry {\n  forChannel(channel: Channel): ChannelProvider | null;\n}',
      "export const mockSmsTester = accountTester('/sms/v1/account');",
      "export const mockEmailTester = accountTester('/email/v1/account');",
      "export type ChannelRegistryDeps = Pick<AppDeps, 'db' | 'env' | 'log' | 'waSender' | 'waSessions'>;",
      'export function createChannelRegistry(deps: ChannelRegistryDeps): ChannelRegistry {\n  return { forChannel: (c) => providers.get(c) ?? null };\n}',
      '',
    ].join('\n');
    expect(registryExports(registry)).toEqual({ added: [], gone: [] });
    const cases: [string, string[]][] = [
      ['export const waFactory = createWhatsAppProvider;', ['waFactory']],
      ['export function sendWhatsApp(to: string) { return createWhatsAppProvider(deps, 0).send(to, c); }', ['sendWhatsApp']],
      ['export default createWhatsAppProvider;', ['default']],
      ['export default async function makeRegistry() {}', ['default']],
      ['export async function* drain() {}', ['drain']],
      ['export class WaSender {}', ['WaSender']],
      ['export const enum Kind { A }', ['Kind']],
      ['export /* c */ let wa = createWhatsAppProvider;', ['wa']],
      ['export { createWhatsAppProvider };', ['createWhatsAppProvider']],
      ['export {\n  createWhatsAppProvider as wa, // the factory\n  mockSmsTester,\n};', ['wa']],
      ["export{createWhatsAppProvider}from'./whatsapp.js';", ['createWhatsAppProvider']],
      ["export type { ChannelProvider } from './types.js';", ['ChannelProvider']],
      ["export * from './whatsapp.js';", ['*']],
      ["export /* c */ * as wa from './whatsapp.js';", ['wa']],
      // What the collector cannot name fails closed: a second declarator, a destructuring, `export =`, the word in a
      // comment.
      ['export const a = 1, waFactory = createWhatsAppProvider;', ['a', '?']],
      ['export const { send } = createWhatsAppProvider(deps, 0);', ['?']],
      ['export = createWhatsAppProvider;', ['?']],
      ['// export the factory', ['?']],
    ];
    for (const [use, added] of cases) {
      expect.soft(registryExports(`${registry}${use}\n`).added, use).toEqual(added);
    }
    // A listed export that is gone fails too, so the list stays exact.
    expect(registryExports(registry.replace('export const mockEmailTester', 'const mockEmailTester'))).toEqual({ added: [], gone: ['mockEmailTester'] });
  });

  it("the opt-out confirmation's exception is the opt-out handler's alone", () => {
    // sendOptOutConfirmation lets one message through to an opted-out address: only the handler may call it.
    const users = sources(SRC)
      .map((f) => relative(SRC, f))
      .filter((f) => /\bsendOptOutConfirmation\b/.test(readFileSync(join(SRC, f), 'utf8')));
    expect(users.sort()).toEqual([join('gate', 'gate.ts'), join('gate', 'optOut.ts')]);
  });
});
