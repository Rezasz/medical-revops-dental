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

// A whole comment: a line comment runs to the end of its line, and a block comment to its first `*/`. Matched whole, no
// part of a comment can stand for code: a `from`, `{` or `}` in one is never read as the export's own.
const COMMENT = String.raw`(?:/\*(?:(?!\*/)[\s\S])*\*/|//[^\n]*(?![^\n]))`;

// Whitespace or a whole comment, between the parts of an export.
const GAP = String.raw`(?:\s|${COMMENT})`;

// The text of an export list, between its braces: comments are taken whole, so a brace in one does not end the list.
const LIST_TEXT = String.raw`(?:[^}/]|${COMMENT}|/(?![/*]))*`;

// An exported create…Provider function: declared, assigned, default-exported or named in an export list, with comments
// allowed between the parts and in the list, and with or without a `;` after the list. A list re-exported from another
// module does not make a provider module: it is an import, which the scan below judges.
// providerModules has two rules. This pattern finds a factory by its name; the `default`/`?` rule finds what has no
// name the scan can read. They overlap on default exports on purpose, and each is pinned alone: this one by "the
// factory pattern finds each factory form by itself", the other by the anonymous and bracketed defaults in "provider
// modules are found, not listed". The `?` rule fails closed and is noisy, so a later task may narrow it: a named
// default factory must stay found if it does, which is why the third alternative stays though the `default` rule
// overlaps it.
const PROVIDER_FACTORY = new RegExp(
  [
    String.raw`\bexport${GAP}+(?:async${GAP}+)?function${GAP}*\*?${GAP}*create\w*Provider\b`,
    String.raw`\bexport${GAP}+(?:const|let|var)${GAP}+create\w*Provider\b`,
    String.raw`\bexport${GAP}+default${GAP}+(?:async${GAP}+)?(?:function${GAP}*\*?${GAP}*)?create\w*Provider\b`,
    String.raw`\bexport${GAP}*\{${LIST_TEXT}\bcreate\w*Provider\b${LIST_TEXT}\}(?!${GAP}*from\b)`,
  ].join('|'),
);

/**
 * The provider modules: non-test files under channels/ that export a create…Provider function (PROVIDER_FACTORY), a
 * default (its name is the importer's to choose, so `export default (createFaxProvider)` and an anonymous default
 * another module re-exports as createFaxProvider are both one), or a name the export collector cannot read (`?`: a
 * second declarator, a destructuring, the word export in a comment or a string). Where it cannot be sure, it flags, but
 * for the two shapes exportedNames names out of scope: a regular expression's literal, read as code, so a // or a
 * slash-star in one can hide a second declarator (`export const SEP = /\/\//, createFaxProvider = …;`), and a template
 * literal inside another's `${…}`. A module found this way that is no provider is reworded, not listed in
 * PROVIDER_MODULES. Out of scope by design: a factory named otherwise where it is defined and renamed create…Provider
 * only by the module that imports it.
 */
function providerModules(src: Sources): string[] {
  return [...src]
    .filter(([f]) => f.startsWith(`channels${sep}`) && !isTest(f))
    .filter(([, text]) => PROVIDER_FACTORY.test(text) || exportedNames(text).some((n) => n === 'default' || n === '?'))
    .map(([f]) => f)
    .sort();
}

// The repo's provider modules, each reviewed, and exactly what providerModules finds in it: a new one fails "the repo's
// provider modules are listed" until a reviewer adds it here. A listed module is excused from the importer scan below
// for its own imports, so a module goes on this list only if it is a provider. A module the fail-closed rule above
// finds that is no provider is reworded, not listed.
const PROVIDER_MODULES: readonly string[] = [
  path('channels', 'infobipSms.ts'), // FD-155: createInfobipSmsProvider over Infobip's SMS API v2, and testInfobipAccount (a GET, never a send)
  path('channels', 'mockEmail.ts'), // createMockEmailProvider; imports postToMockProvider from mockSms
  path('channels', 'mockSms.ts'), // createMockSmsProvider, and postToMockProvider, the mock POST both mocks share
  path('channels', 'social.ts'), // FD-77: createSocialProvider, over the `social` connector's reply tool; refuses a public comment reply that FD-70's check flags
  path('channels', 'twilioSms.ts'), // FD-154: createTwilioSmsProvider over Twilio's Messages API, and testTwilioAccount (a GET, never a send)
  path('channels', 'voice.ts'), // FD-64: createMockVoiceProvider (say into a call, or dial) and createMockVoiceControl (forward, hang up); imports postToMockProvider
  path('channels', 'webchat.ts'), // FD-67: createWebchatProvider; local, returns an id and stores nothing (the widget polls)
  path('channels', 'whatsapp.ts'), // createWhatsAppProvider, over deps.waSender
];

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

// The registry's exports, each reviewed: none hands out a provider, so forChannel stays the only way to one. This list
// pins the exports' names, and REGISTRY_MEMBERS below the names of ChannelRegistry's members: a new one fails its test
// until a reviewer adds it. Neither pins what a listed value export hands out: a mockSmsTester redefined to build a
// provider passes both, and is left to review.
const REGISTRY_EXPORTS: readonly string[] = [
  'ChannelRegistry', // a type: forChannel (the gate's way to a provider), reload, webhookSecret (a secret, no provider)
  'ChannelRegistryDeps', // a type: what the registry reads from deps
  'channelOffer', // a boolean/id, no provider: FD-81's checklist asks whether a channel is offered and by which integration
  'createChannelRegistry', // the registry object; the providers stay in its closure
  'InfobipSmsAccount', // FD-155: a type: the Infobip webhooks' integration id, practice number and webhook secret; no provider
  'infobipSmsTester', // FD-155: a key check, GET /sms/3/logs?limit=1, that sends nothing
  'mockEmailTester', // an account check, GET /email/v1/account, that sends nothing
  'mockSmsTester', // an account check, GET /sms/v1/account, that sends nothing
  'TwilioSmsAccount', // FD-154: a type: the Twilio webhooks' integration id, practice number and signing key; no provider
  'twilioSmsTester', // FD-154: an account check, GET /Accounts/{Sid}.json, that sends nothing
];

// The export forms, each tried where `export` stands: a default export, `export *`, an export list, a declaration.
const EXPORT_DEFAULT = new RegExp(String.raw`export${GAP}+default\b`, 'y');
const EXPORT_STAR = new RegExp(String.raw`export${GAP}*(?:type${GAP}*)?\*(?:${GAP}*as${GAP}+([\w$]+))?`, 'y');
const EXPORT_LIST = new RegExp(String.raw`export${GAP}*(?:type${GAP}*)?\{(${LIST_TEXT})\}`, 'y');
const EXPORT_DECLARATION = new RegExp(
  String.raw`export${GAP}+(?:declare${GAP}+)?(?:abstract${GAP}+)?(?:async${GAP}+)?` +
    String.raw`(?:function${GAP}*\*?${GAP}*|(?:class|interface|type|enum|const${GAP}+enum|namespace|module)${GAP}+|(const|let|var)${GAP}+)([\w$]+)`,
  'y',
);
const EXPORT_LIST_ITEM = /^(?:type\s+)?([\w$]+)(?:\s+as\s+([\w$]+))?$/;

/** The index of the quote that closes the string opening at `at`, past escaped quotes; -1 if it never closes. */
function stringEnd(text: string, at: number): number {
  const quote = text.charAt(at);
  for (let i = at + 1; i < text.length; i++) {
    const c = text.charAt(i);
    if (c === '\\') i++;
    else if (c === quote) return i;
  }
  return -1;
}

/**
 * Whether a const, let or var statement has a second declarator: a comma outside brackets, strings and comments, before
 * `;`. An unclosed string or comment, or no `;`, counts as one: it cannot be sure.
 */
function declaresMore(text: string, from: number): boolean {
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    const c = text.charAt(i);
    if (c === "'" || c === '"' || c === '`') {
      i = stringEnd(text, i);
      if (i < 0) return true;
    } else if (text.startsWith('//', i) || text.startsWith('/*', i)) {
      const end = text.startsWith('//', i) ? text.indexOf('\n', i) : text.indexOf('*/', i + 2) + 1;
      if (end <= 0) return true;
      i = end;
    } else if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
    else if (depth <= 0 && c === ';') return false;
    else if (depth <= 0 && c === ',') return true;
  }
  return true;
}

/**
 * Every name the text exports, in order: `default`, `*` for a bare `export *`, and `?` for an `export` it cannot name,
 * so it fails closed: a destructuring, `export =`, a second declarator or a generic's comma it cannot place, an unclosed
 * string or comment after a declarator, the word export in a comment or a string. A comment between an export's parts,
 * in its list or between declarators is read past whole (a line comment to its line's end, a block comment to its
 * close), so it hides no name and makes none. Out of scope, as for the scans above, and named in providerModules' doc:
 * a regular expression's literal, read as code (a // or a slash-star in one reads as a comment, which can hide a second
 * declarator), and a template literal inside another's `${…}`.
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

// ChannelRegistry's members, each reviewed. deps.channels is a ChannelRegistry, so these are all a route can reach on
// it. No file but the registry may widen ChannelRegistry: a declaration or a module augmentation (`declare module
// './registry.js'`) in any other non-test source is read too, and its members must be listed. A new member fails "the
// channel registry's members are listed" until a reviewer adds it here, within the hand lexer's limit: a regular
// expression's literal holding // or a slash-star in a declarator run, or before an interface member, hides what
// follows it (blankComments reads such a literal as code). The object
// createChannelRegistry returns is not listed apart: while that function is declared to return ChannelRegistry and
// returns the object literal itself, tsc refuses a member the interface lacks (TS2353, an excess property).
const REGISTRY_MEMBERS: readonly string[] = [
  'forChannel', // the gate's way to a provider; only the files in ALLOWED may name it
  'reload', // drops the providers, returns nothing
  'webhookSecret', // the enabled channel's webhook secret, a string; never a provider
  'voiceControl', // FD-64: the voice channel's forward and hang-up, which send nothing; only calls/ may name it (calls.attack.test.ts)
  'twilioSms', // FD-154: the Twilio SMS channel's integration id, number and Auth Token (the webhooks' signing key); never a provider
  'infobipSms', // FD-155: the Infobip SMS channel's integration id, number and webhook secret; never a provider
];

/**
 * The text with each comment's characters, line breaks aside, turned to spaces, so it keeps its length. Strings ('…',
 * "…", `…`) are skipped whole, so a // or a slash-star in one opens no comment. A regular expression's literal is read
 * as code: one holding // or a slash-star opens a comment here, so in a declarator run, or before an interface member,
 * it hides what follows. Type text has no such literal, which is what this is used on.
 */
const blankComments = (text: string): string =>
  text.replace(/'(?:\\[\s\S]|[^'\\\n])*'?|"(?:\\[\s\S]|[^"\\\n])*"?|`(?:\\[\s\S]|[^`\\])*`?|\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\n]*/g, (m) =>
    m.startsWith('/') ? m.replace(/[^\n]/g, ' ') : m,
  );

// A member's name at the start of its text: a method (`name(` or `name<`), optionally `?`, or a property (`name:`).
const MEMBER_NAME = /^(?:readonly\s+)?([A-Za-z_$][\w$]*)\s*\??\s*[(:<]/;

/**
 * The members of every `interface <name>` in the text (a second declaration merges into the first), read with comments
 * blanked. Members end at a `;`, `,` or line break outside brackets and strings. `?` for a member it cannot name, so it
 * fails closed: an index or call signature, an accessor, a quoted or computed name, the rest of a member that runs on
 * past a line break when that rest cannot be named; and for an interface that extends another or takes type
 * parameters, whose members come from elsewhere, or whose body does not close. A rest that starts with a name gives
 * that name instead (`all():` then `Map<…>` on the next line gives `all` and `Map`), and a construct signature
 * `new (): X` gives `new`. Neither is listed, so both still fail the test.
 */
function interfaceMembers(text: string, name: string): string[] {
  const code = blankComments(text);
  return [...code.matchAll(new RegExp(String.raw`\binterface\s+${name}\b([^{]*)\{`, 'g'))].flatMap((m) => {
    const parts: string[] = (m[1] ?? '').trim() === '' ? [] : ['?'];
    let depth = 0;
    let start = m.index + m[0].length;
    for (let i = start; i < code.length; i++) {
      const c = code.charAt(i);
      const closes = ')]}'.includes(c) || (c === '>' && code.charAt(i - 1) !== '=');
      if (c === "'" || c === '"' || c === '`') {
        i = stringEnd(code, i);
        if (i < 0) break;
      } else if ('([{<'.includes(c)) depth++;
      else if (closes && depth > 0) depth--;
      else if (depth === 0 && (closes || ';,\n'.includes(c))) {
        parts.push(code.slice(start, i));
        if (closes) return parts.map((p) => p.trim()).filter((p) => p !== '').map((p) => MEMBER_NAME.exec(p)?.[1] ?? '?');
        start = i + 1;
      }
    }
    return ['?'];
  });
}

/**
 * ChannelRegistry's members that are not on the list, and the listed ones it no longer has. A member is added if any
 * text gives it (an augmentation elsewhere widens the interface), but gone is judged on the registry file's own text
 * alone: an unrelated interface of the same name in another file does not keep a deleted member alive. Each text is
 * read on its own, so an unclosed construct in one cannot swallow the next.
 */
function registryMembers(registry: string, ...elsewhere: string[]): { added: string[]; gone: string[] } {
  const own = interfaceMembers(registry, 'ChannelRegistry');
  const all = [...own, ...elsewhere.flatMap((text) => interfaceMembers(text, 'ChannelRegistry'))];
  return {
    added: all.filter((n) => !REGISTRY_MEMBERS.includes(n)),
    gone: REGISTRY_MEMBERS.filter((n) => !own.includes(n)),
  };
}

// ───────────── who may send as a workflow, and who may dial ─────────────

// A workflow author is the text `kind: 'workflow'` (any quotes), or a constant another file defines with it (waitlist/fill.ts's
// WORKFLOW_ACTOR). The gate lets a workflow author send proactively, and dial (FD-64's voice rule), so the files that
// both name one and send through the gate are listed: a new one is reviewed.
const WORKFLOW_AUTHOR_SENDERS = (file: string): boolean =>
  file.startsWith(`workflows${sep}`) ||
  [
    // sends its offers as the waitlist workflow, on SMS threads only
    path('waitlist', 'fill.ts'),
    // sends the satisfaction survey as the survey workflow, on SMS, email and WhatsApp threads only, never voice
    path('survey', 'job.ts'),
    // the gate race test's worker thread: it sends as a workflow to race the caps, and names no channel but SMS
    path('gate', 'race.worker.mjs'),
  ].includes(file);

const WORKFLOW_KIND = /\bkind\s*:\s*(['"`])workflow\1/;

/**
 * Constants a file exports as a workflow actor, for another file to use: `export const WORKFLOW_ACTOR: Actor = { kind:
 * 'workflow', ... }`, or a top-level `const` that an `export { WORKFLOW_ACTOR }` list exports. A file's private
 * constant (`ENGINE_ACTOR`) is not one, and neither is a local in a function.
 */
const workflowConstants = (src: Sources): string[] =>
  [...src.entries()]
    .filter(([file]) => !isTest(file))
    .flatMap(([, text]) =>
      [...text.matchAll(/^(export\s+)?const\s+([A-Za-z_$][\w$]*)\b[^=\n]*=\s*\{\s*kind\s*:\s*(['"`])workflow\3/gm)]
        .filter((m) => m[1] !== undefined || [...text.matchAll(/\bexport\s*\{([^}]*)\}/g)].some((l) => new RegExp(`\\b${m[2]}\\b`).test(l[1] ?? '')))
        .map((m) => m[2] as string),
    );

const namesWorkflowAuthor = (text: string, constants: readonly string[]): boolean =>
  WORKFLOW_KIND.test(text) || constants.some((c) => new RegExp(`\\b${c}\\b`).test(text));

/** The files that send through the gate and name a workflow author. */
function workflowSenders(src: Sources): string[] {
  const constants = workflowConstants(src);
  return [...src.entries()]
    .filter(([file, text]) => !isTest(file) && /\bsendThroughGate\b/.test(text) && namesWorkflowAuthor(text, constants))
    .map(([file]) => file)
    .sort();
}

/** Of those, the ones that name the voice channel. */
const workflowDialers = (src: Sources): string[] => workflowSenders(src).filter((f) => /'voice'/.test(src.get(f) ?? ''));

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

    // More export shapes (FD-98's re-review, n1), in a second folder so the one above keeps its lists.
    const factory = 'function createKiteProvider(): ChannelProvider {\n  return kite;\n}\n';
    const kites: Sources = new Map([
      // An export list with no `;`, then a comment that holds `from`: on its line, or on the next. Then the control.
      [path('channels', 'kite.ts'), `${factory}export { createKiteProvider } // split from mockSms\n`],
      [path('channels', 'kiteNote.ts'), `${factory}export { createKiteProvider }\n// from the old fax module\n`],
      [path('channels', 'kiteControl.ts'), `${factory}export { createKiteProvider }; // split from mockSms\n`],
      // A comment in the list with a brace in it.
      [path('channels', 'kiteList.ts'), `${factory}export {\n  kiteVersion, // {major}\n  createKiteProvider,\n};\n`],
      // A second declarator, a destructuring, a default in brackets.
      [path('channels', 'kitePair.ts'), 'export const a = 1, createKiteProvider = (): ChannelProvider => kite;\n'],
      [path('channels', 'kiteSet.ts'), 'export const { createKiteProvider } = makeProviders();\n'],
      [path('channels', 'kiteDefault.ts'), 'const createKiteProvider = (): ChannelProvider => kite;\nexport default (createKiteProvider);\n'],
      // An anonymous default, named only where another module re-exports it.
      [path('channels', 'faximpl.ts'), "export default function (o: FaxOptions): ChannelProvider {\n  return { channel: 'fax', integrationId: o.id, send: async () => ({ ok: true }) };\n}\n"],
      [path('channels', 'fax.ts'), "export { default as createFaxProvider } from './faximpl.js';\n"],
      // A re-export stays an import, whatever its comments hold.
      [path('channels', 'index.ts'), "export {\n  createKiteProvider, // }\n} from './kite.js'; // from kite\n"],
    ]);
    expect
      .soft(providerModules(kites))
      .toEqual(['faximpl.ts', 'kite.ts', 'kiteControl.ts', 'kiteDefault.ts', 'kiteList.ts', 'kiteNote.ts', 'kitePair.ts', 'kiteSet.ts'].map((f) => path('channels', f)));
    // A route that takes the anonymous default straight from its module is flagged, and so are the two re-exports.
    const faxRoute = path('routes', 'fax.ts');
    const fax = "import createFaxProvider from '../channels/faximpl.js';\ncreateFaxProvider(o).send(to, content);\n";
    expect.soft(providerImporters(new Map([...kites, [faxRoute, fax]]))).toEqual([path('channels', 'fax.ts'), path('channels', 'index.ts'), faxRoute]);
  });

  it('the factory pattern finds each factory form by itself', () => {
    // Without the `default`/`?` rule that overlaps it, so neither can go dead behind the other.
    for (const form of [
      'export function createFaxProvider(',
      'export const createFaxProvider =',
      'export default function createFaxProvider(',
      'export default async function createFaxProvider(',
      'export default createFaxProvider;',
      'export { createFaxProvider };',
    ]) {
      expect.soft(PROVIDER_FACTORY.test(form), form).toBe(true);
    }
    // A re-export is an import, not a factory.
    expect(PROVIDER_FACTORY.test("export { createFaxProvider } from './faximpl.js';")).toBe(false);
  });

  it("the repo's provider modules are listed, so a new one is reviewed", () => {
    // Exact, not "contains": a module found besides the three would be excused from the importer scan for its own
    // imports (PM consult 6).
    expect(providerModules(readSources())).toEqual(PROVIDER_MODULES);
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

    // In memory: the registry's ten exports, then one more of each kind.
    const registry = [
      'export interface ChannelRegistry {\n  forChannel(channel: Channel): ChannelProvider | null;\n}',
      "export const mockSmsTester = accountTester('/sms/v1/account');",
      "export const mockEmailTester = accountTester('/email/v1/account');",
      'export interface TwilioSmsAccount {\n  integrationId: number;\n}',
      'export const twilioSmsTester: IntegrationTester = (view, secret, signal) => testTwilioAccount(f, view, secret, signal);',
      'export interface InfobipSmsAccount {\n  integrationId: number;\n}',
      'export const infobipSmsTester: IntegrationTester = (view, secret, signal) => testInfobipAccount(f, view, secret, signal);',
      "export type ChannelRegistryDeps = Pick<AppDeps, 'db' | 'env' | 'log' | 'waSender' | 'waSessions'>;",
      'export function channelOffer(channels: ChannelRegistry, channel: Channel) {\n  return null;\n}',
      'export function createChannelRegistry(deps: ChannelRegistryDeps): ChannelRegistry {\n  return { forChannel: (c) => providers.get(c) ?? null };\n}',
      '',
    ].join('\n');
    expect(registryExports(registry)).toEqual({ added: [], gone: [] });
    // Copies where mockSmsTester is not exported, or not there at all, for the cases that write it themselves.
    const smsUnexported = registry.replace('export const mockSmsTester', 'const mockSmsTester');
    const smsGone = registry.replace("export const mockSmsTester = accountTester('/sms/v1/account');\n", '');
    const cases: [string, string[], string?][] = [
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
      // A comment in an export list, between declarators or after `export` hides no name, and makes none (FD-98's
      // re-review, n2). So does a string that holds an escaped quote.
      ['const waFactory = createWhatsAppProvider;\nexport {\n  mockSmsTester, // returns {ok}\n  waFactory,\n};', ['waFactory'], smsUnexported],
      ["export const mockSmsTester = accountTester('/sms/v1/account') // GET; sends nothing\n  , waFactory = createWhatsAppProvider;", ['?'], smsGone],
      ["export const mockSmsTester = accountTester('/sms/v1/account') /* GET; sends nothing */, waFactory = createWhatsAppProvider;", ['?'], smsGone],
      ['export // {mockSmsTester}\nconst waFactory = createWhatsAppProvider;', ['waFactory']],
      ["export const note = 'it\\'s; fine', waFactory = createWhatsAppProvider;", ['note', '?']],
    ];
    for (const [use, added, base = registry] of cases) {
      expect.soft(registryExports(`${base}${use}\n`).added, use).toEqual(added);
    }
    // A listed export that is gone fails too, so the list stays exact.
    expect(registryExports(registry.replace('export const mockEmailTester', 'const mockEmailTester'))).toEqual({ added: [], gone: ['mockEmailTester'] });
  });

  it("the channel registry's members are listed, so a new one is reviewed", () => {
    // Every non-test source, not the registry alone: an augmentation elsewhere widens the interface too.
    const repo = readSources();
    expect(repo.has(REGISTRY)).toBe(true);
    const elsewhere = [...repo].filter(([file]) => file !== REGISTRY).map(([, text]) => text);
    expect(registryMembers(repo.get(REGISTRY) ?? '', ...elsewhere)).toEqual({ added: [], gone: [] });

    // In memory: the interface as the registry writes it, then one more member of each kind.
    const registry = [
      'export interface ChannelRegistry {',
      '  /** null: no enabled channel holds the role */',
      '  forChannel(channel: Channel): ChannelProvider | null;',
      '  /** drop the providers; the next ask reads the store */',
      '  reload(): void;',
      "  /** The enabled channel's webhook secret, read when asked. Server-internal: never in a response or a log. */",
      "  webhookSecret(channel: 'sms' | 'email' | 'voice'): string | null;",
      '  /** The enabled voice channel\'s call control (FD-64), or null with none. */',
      '  voiceControl?(): VoiceControl | null;',
      "  /** FD-154: the enabled SMS channel when Twilio holds it, or null. */",
      '  twilioSms?(): TwilioSmsAccount | null;',
      "  /** FD-155: the enabled SMS channel when Infobip holds it, or null. */",
      '  infobipSms?(): InfobipSmsAccount | null;',
      '}',
      '',
      'export function createChannelRegistry(deps: ChannelRegistryDeps): ChannelRegistry {',
      '  return { forChannel: (c) => providers.get(c) ?? null, reload() {}, webhookSecret: () => null };',
      '}',
      '',
    ].join('\n');
    expect(registryMembers(registry)).toEqual({ added: [], gone: [] });
    const withMember = (member: string): string => registry.replace('  reload(): void;\n', `  reload(): void;\n  ${member}\n`);
    const cases: [string, string[]][] = [
      ['all(): Map<Channel, ChannelProvider>;', ['all']],
      ['all?(): Map<Channel, ChannelProvider>;', ['all']],
      ['all: () => Map<Channel, ChannelProvider>;', ['all']],
      ['readonly all: ReadonlyMap<Channel, ChannelProvider>;', ['all']],
      ['all<C extends Channel>(channel: C): ChannelProvider[];', ['all']],
      // Members split by a comma, or by a line break alone.
      ['all(): Map<Channel, ChannelProvider>, each(): void;', ['all', 'each']],
      ['all(): Map<Channel, ChannelProvider>', ['all']],
      // A comment with a brace or a semicolon in it hides no member.
      ['/** }; */ all(): Map<Channel, ChannelProvider>;', ['all']],
      ['// }; {\n  all(): Map<Channel, ChannelProvider>;', ['all']],
      // What the collector cannot name fails closed: an index or call signature, an accessor, a quoted or computed name.
      ['[channel: string]: ChannelProvider;', ['?']],
      ['(channel: Channel): ChannelProvider;', ['?']],
      ['get all(): Map<Channel, ChannelProvider>;', ['?']],
      ["'all'(): Map<Channel, ChannelProvider>;", ['?']],
      ['[ALL](): Map<Channel, ChannelProvider>;', ['?']],
    ];
    for (const [member, added] of cases) {
      expect.soft(registryMembers(withMember(member)).added, member).toEqual(added);
    }
    // Members from elsewhere: a second declaration merges into the first, and a base type brings its own.
    const merged = `${registry}interface ChannelRegistry {\n  all(): Map<Channel, ChannelProvider>;\n}\n`;
    expect.soft(registryMembers(merged).added).toEqual(['all']);
    // An augmentation in another file widens it too, so every source is read (each on its own).
    const augmentation = "declare module './registry.js' {\n  interface ChannelRegistry {\n    all?(): Map<Channel, ChannelProvider>;\n  }\n}\n";
    expect.soft(registryMembers(registry, augmentation).added).toEqual(['all']);
    expect.soft(registryMembers(registry.replace('ChannelRegistry {', 'ChannelRegistry extends ProviderSource {')).added).toEqual(['?']);
    // A listed member that is gone fails too, so the list stays exact.
    expect.soft(registryMembers(registry.replace('  reload(): void;\n', ''))).toEqual({ added: [], gone: ['reload'] });
    // Gone is judged on the registry's own text: an unrelated interface of the same name elsewhere does not hide it.
    const unrelated = 'interface ChannelRegistry { reload(): void }\n';
    expect.soft(registryMembers(registry.replace('  reload(): void;\n', ''), unrelated)).toEqual({ added: [], gone: ['reload'] });
  });

  it("the opt-out confirmation's exception is the opt-out handler's alone", () => {
    // sendOptOutConfirmation lets one message through to an opted-out address: only the handler may call it.
    const users = sources(SRC)
      .map((f) => relative(SRC, f))
      .filter((f) => /\bsendOptOutConfirmation\b/.test(readFileSync(join(SRC, f), 'utf8')));
    expect(users.sort()).toEqual([join('gate', 'gate.ts'), join('gate', 'optOut.ts')]);
  });

  it("a workflow author reaches the gate only from server/src/workflows and the waitlist's offers, and only workflows names the voice channel", () => {
    const src = readSources();
    // Asserted first, so a renamed constant or a moved file cannot make the scan pass on nothing.
    expect(workflowConstants(src)).toContain('WORKFLOW_ACTOR');
    const senders = workflowSenders(src);
    expect(senders).toContain(path('workflows', 'cadence.ts'));
    expect(senders).toContain(path('waitlist', 'fill.ts'));
    expect(senders.filter((f) => !WORKFLOW_AUTHOR_SENDERS(f))).toEqual([]);
    const dialers = workflowDialers(src);
    expect(dialers).toContain(path('workflows', 'call.ts'));
    expect(dialers.filter((f) => !f.startsWith(`workflows${sep}`))).toEqual([]);
  });

  it('the workflow-author scan finds a send outside the list, and a dial outside workflows/', () => {
    const base: [string, string][] = [
      [path('workflows', 'cadence.ts'), "await sendThroughGate(deps, { author: { kind: 'workflow', key: 'recall' } });"],
      [path('waitlist', 'fill.ts'), "export const WORKFLOW_ACTOR: Actor = { kind: 'workflow', key: 'waitlist_offer' };\nawait sendThroughGate(deps, { author: WORKFLOW_ACTOR });"],
    ];
    const outside = new Map([...base, [path('billing', 'dunning.ts'), "await sendThroughGate(deps, { author: { kind: 'workflow', key: 'x' } });"]]);
    expect(workflowSenders(outside).filter((f) => !WORKFLOW_AUTHOR_SENDERS(f))).toEqual([path('billing', 'dunning.ts')]);
    // The kind is found in double quotes and in backticks too.
    for (const kind of ['"workflow"', '`workflow`']) {
      const quoted = new Map([...base, [path('billing', 'dunning.ts'), `await sendThroughGate(deps, { author: { kind: ${kind}, key: 'x' } });`]]);
      expect.soft(workflowSenders(quoted).filter((f) => !WORKFLOW_AUTHOR_SENDERS(f)), kind).toEqual([path('billing', 'dunning.ts')]);
    }
    // A constant defined in another file is a workflow author wherever it is named.
    const viaConstant = new Map([...base, [path('billing', 'dunning.ts'), "await sendThroughGate(deps, { author: WORKFLOW_ACTOR });"]]);
    expect(workflowSenders(viaConstant).filter((f) => !WORKFLOW_AUTHOR_SENDERS(f))).toEqual([path('billing', 'dunning.ts')]);
    // A constant exported only through an `export { … }` list is found too.
    const listed = new Map([
      [path('workflows', 'cadence.ts'), "await sendThroughGate(deps, { author: { kind: 'workflow', key: 'recall' } });"],
      [path('waitlist', 'fill.ts'), "const WORKFLOW_ACTOR: Actor = { kind: 'workflow', key: 'waitlist_offer' };\nexport { WORKFLOW_ACTOR };\nawait sendThroughGate(deps, { author: WORKFLOW_ACTOR });"],
      [path('billing', 'dunning.ts'), "await sendThroughGate(deps, { author: WORKFLOW_ACTOR });"],
    ]);
    expect(workflowConstants(listed)).toEqual(['WORKFLOW_ACTOR']);
    expect(workflowSenders(listed).filter((f) => !WORKFLOW_AUTHOR_SENDERS(f))).toEqual([path('billing', 'dunning.ts')]);
    // A file that names a workflow actor and never sends is no sender (the exceptions' items).
    const quiet = new Map([...base, [path('exceptions', 'va.ts'), "const actor = { kind: 'workflow', key: 'va' };"]]);
    expect(workflowSenders(quiet).filter((f) => !WORKFLOW_AUTHOR_SENDERS(f))).toEqual([]);
    // The waitlist is allowed to send, and not to dial.
    const dials = new Map([
      [path('workflows', 'call.ts'), "await sendThroughGate(deps, { author: { kind: 'workflow', key: 'recall' }, channel: 'voice' });"],
      [path('waitlist', 'fill.ts'), "export const WORKFLOW_ACTOR: Actor = { kind: 'workflow', key: 'w' };\nawait sendThroughGate(deps, { author: WORKFLOW_ACTOR, channel: 'voice' });"],
    ]);
    expect(workflowDialers(dials).filter((f) => !f.startsWith(`workflows${sep}`))).toEqual([path('waitlist', 'fill.ts')]);
    expect(workflowDialers(new Map(base))).toEqual([]);
  });

  it("only the engine sends the gate's emergency message", () => {
    // sendEmergencyMessage lets the 911 past rule 3's conversion and the assistant's reply cap: only the engine's
    // emergency card may call it.
    const users = sources(SRC)
      .map((f) => relative(SRC, f))
      .filter((f) => /\bsendEmergencyMessage\b/.test(readFileSync(join(SRC, f), 'utf8')));
    expect(users.sort()).toEqual([join('assistant', 'engine.ts'), join('gate', 'gate.ts')]);
  });

  // The demo reset (FD-87) clears our activity and never the audit log: its own row must outlive it. The log's triggers
  // refuse a delete, but a scan keeps the reset from ever being written to try one (or to drop the triggers).
  /** A statement that names the table: after FROM, INTO, UPDATE, TABLE, ON or JOIN, quoted or not. A list entry or a trigger's name does not match. */
  const namesAuditLog = (text: string): boolean => /\b(?:FROM|INTO|UPDATE|TABLE|ON|JOIN)\s+["'`\[]?audit_log\b/i.test(text);

  it('no SQL in server/src/demo names audit_log', () => {
    const files = sources(join(SRC, 'demo')).map((f) => relative(SRC, f));
    // Asserted first, so a moved folder cannot make the scan pass on nothing: the lists name the table as an entry, and must still pass
    expect(files).toContain(path('demo', 'resetTables.ts'));
    expect(files).toContain(path('demo', 'time.ts'));
    expect(readFileSync(join(SRC, 'demo', 'resetTables.ts'), 'utf8')).toContain("'audit_log'");
    expect(files.filter((f) => namesAuditLog(readFileSync(join(SRC, f), 'utf8')))).toEqual([]);
  });

  it('the audit_log scan finds each statement that names the table, and not a list entry', () => {
    for (const sql of [
      "db.prepare('DELETE FROM audit_log')",
      'db.exec(`DELETE\n  FROM   audit_log WHERE id < 5`)',
      'INSERT INTO audit_log (at) VALUES (1)',
      "UPDATE audit_log SET detail = '{}'",
      'DROP TABLE audit_log',
      'CREATE TRIGGER t BEFORE DELETE ON audit_log BEGIN SELECT 1; END',
      'SELECT * FROM x JOIN audit_log a ON a.id = x.id',
      'DELETE FROM "audit_log"',
      'delete from audit_log',
    ]) expect(namesAuditLog(sql), sql).toBe(true);
    for (const text of ["  'audit_log',\n  'agents',", "DROP TRIGGER audit_log_no_delete", "FROM audit_logs_archive", "// the audit_log is kept"]) expect(namesAuditLog(text), text).toBe(false);
  });
});
