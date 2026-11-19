import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('.', import.meta.url));
const WEB = join(SRC, '..');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

// `prima` is word-bounded so the "primary" button variant is not a hit.
// Manrope is the brand kit's body face again (FD-97); a font CDN is still forbidden.
const OLD_BRAND = /\bprima\b|lead desk|luxury|playfair|fonts\.googleapis|fonts\.gstatic|crest\.png|logo\.png|\+971/i;

describe('brand', () => {
  it('no Prima brand or UAE example remains', () => {
    const files = [
      ...walk(SRC).filter((f) => !/\.test\.tsx?$/.test(f)),
      join(WEB, 'index.html'),
      join(WEB, 'vite.config.ts'),
    ];
    expect(files.length).toBeGreaterThan(20);
    const hits = files.flatMap((file) =>
      readFileSync(file, 'utf8')
        .split('\n')
        .flatMap((line, i) => (OLD_BRAND.test(line) ? [`${relative(WEB, file)}:${i + 1}: ${line.trim()}`] : [])),
    );
    expect(hits).toEqual([]);
  });

  // Static files cannot import brand.ts, so the push service worker, the icon and the pages in public/ are scanned too.
  it('no Prima brand remains in the text files of web/public', () => {
    const files = walk(join(WEB, 'public')).filter((f) => /\.(js|json|webmanifest|svg|html)$/i.test(f));
    expect(files.map((f) => relative(WEB, f))).toContain('public/push-sw.js');
    const hits = files.flatMap((file) =>
      readFileSync(file, 'utf8')
        .split('\n')
        .flatMap((line, i) => (OLD_BRAND.test(line) ? [`${relative(WEB, file)}:${i + 1}: ${line.trim()}`] : [])),
    );
    expect(hits).toEqual([]);
  });
});

// ───────── FD-97: the Medical RevOps brand kit ─────────

const PUBLIC = join(WEB, 'public');
const css = readFileSync(join(SRC, 'styles.css'), 'utf8');

/** The first block whose header is exactly `header`, braces balanced: its body and its [start, end) in `source`. */
function blockAt(source: string, header: string): { body: string; start: number; end: number } {
  const at = source.indexOf(`${header} {`);
  expect(at, `block ${header}`).toBeGreaterThanOrEqual(0);
  let depth = 1;
  let i = at + header.length + 2;
  const bodyStart = i;
  for (; depth > 0 && i < source.length; i++) depth += source[i] === '{' ? 1 : source[i] === '}' ? -1 : 0;
  return { body: source.slice(bodyStart, i - 1), start: at, end: i };
}

function declarations(body: string): Map<string, string> {
  return new Map([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
}

const LIGHT = blockAt(css, ':root');
const DARK = blockAt(css, ':root[data-theme="dark"]');
const MEDIA = blockAt(css, '@media (prefers-color-scheme: dark)');
const SYSTEM_DARK = blockAt(MEDIA.body, ':root:not([data-theme="light"])');
const THEMES = { light: declarations(LIGHT.body), dark: declarations(DARK.body) };

function hex(theme: keyof typeof THEMES, token: string): string {
  const value = THEMES[theme].get(token);
  expect(value, `${theme} ${token}`).toMatch(/^#[0-9a-f]{6}$/i);
  return value!;
}

/** WCAG 2 relative luminance and contrast ratio. */
function luminance(color: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(color.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** The rules of a stylesheet, comments gone: each `selector { body }` with no nested block (an @media's inner rules come one by one). */
function cssRules(source: string): Array<{ selector: string; body: string }> {
  return [...source.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selector: m[1]!.trim().replace(/\s+/g, ' '),
    body: m[2]!,
  }));
}

/** A selector's comma parts, split only at depth 0, so `:is(a, b)` stays whole. */
function selectorParts(selector: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < selector.length; i++) {
    const c = selector[i];
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) {
      parts.push(selector.slice(from, i).trim());
      from = i + 1;
    }
  }
  parts.push(selector.slice(from).trim());
  return parts.filter(Boolean);
}

/**
 * Rules that set `color: var(--accent)` or `var(--accent-2)`: fills, not text. A comma part that ends in svg is an
 * icon stroke, held to 3:1, and is skipped on its own: a text part beside it is still a hit (FD-97's N1).
 */
export function fillTextHits(css: string): string[] {
  const hits: string[] = [];
  for (const { selector, body } of cssRules(css)) {
    const parts = selectorParts(selector).filter((part) => !/(^|\s)svg$/.test(part));
    if (parts.length === 0) continue;
    for (const m of body.matchAll(/(?<![\w-])color:\s*var\(--accent(?:-2)?\)/g)) hits.push(`${parts.join(', ')} { ${m[0]} }`);
  }
  return hits;
}

type TokenKind = 'text' | 'ground' | 'tint' | 'fill' | 'border' | 'other';

/** Every token of the light block, by the job its colour does. A token missing here is a hit, so a new one is classed on purpose. */
const TOKEN_KINDS: Record<string, TokenKind> = {
  '--bg': 'ground',
  '--surface': 'ground',
  '--surface-2': 'ground',
  '--sidebar-bg': 'ground',
  '--sidebar-hover': 'ground',
  '--sidebar-active': 'ground',
  '--sidebar-border': 'border',
  '--sidebar-text': 'text',
  '--sidebar-muted': 'text',
  '--sidebar-marker': 'fill',
  '--qr-ground': 'ground',
  '--border': 'border',
  '--border-field': 'border',
  '--focus': 'border',
  '--text': 'text',
  '--muted': 'text',
  '--accent-text': 'text',
  '--accent-2-text': 'text',
  '--attention-text': 'text',
  '--on-accent': 'text',
  '--accent': 'fill',
  '--accent-2': 'fill',
  '--danger': 'fill',
  '--warning': 'fill',
  '--success': 'fill',
  '--attention': 'fill',
  '--series-1': 'fill',
  '--series-2': 'fill',
  '--series-3': 'fill',
  '--series-4': 'fill',
  '--series-5': 'fill',
  '--series-6': 'fill',
  '--brand-gradient': 'fill',
  '--overlay': 'fill',
  '--accent-50': 'tint',
  '--accent-2-50': 'tint',
  '--danger-50': 'tint',
  '--warning-50': 'tint',
  '--success-50': 'tint',
  '--attention-50': 'tint',
  '--radius': 'other',
  '--radius-sm': 'other',
  '--shadow': 'other',
  '--shadow-knob': 'other',
  '--font-display': 'other',
  '--font-body': 'other',
  '--font-mono': 'other',
  '--topbar-h': 'other',
};

/** What `color:` may take (FD-86's plan): the text tokens, the status colours, the series (legend swatches), and the keywords. */
const TEXT_COLOURS = new Set(['--text', '--muted', '--accent-text', '--accent-2-text', '--attention-text', '--on-accent', '--danger', '--warning', '--success']);

/**
 * An exception, with the reason. At most 10: a new one is a decision, not a habit. `file` is the end of a path under web/
 * ('' for any file); `token` ends in * for a prefix. The first five are marks that are not text and not a surface.
 */
const PAIRING_ALLOWED: Array<{ file: string; prop: 'color' | 'background' | 'any'; token: string; reason: string }> = [
  { file: '', prop: 'background', token: '--muted', reason: 'neutral status dots, bars and tracks: a mark held to 3:1 on its ground, not text' },
  { file: '', prop: 'background', token: '--border', reason: 'a hairline, track or grab handle drawn as a box: the border colour is the ground it needs' },
  { file: '', prop: 'background', token: '--text', reason: 'the inverse toast and the player head and marker: ink as a surface, with --bg text on it' },
  { file: '', prop: 'background', token: '--on-accent', reason: 'the toggle knob and a chip tint over --accent: white drawn as a mark on a fill' },
  { file: '', prop: 'background', token: 'currentColor', reason: 'a dot or wave that takes the colour of the text beside it' },
  { file: '', prop: 'color', token: '--bg', reason: 'text on the inverse toast, whose ground is --text' },
  { file: 'website/editor/editor.css', prop: 'any', token: '--look-*', reason: 'the preview of the practice-chosen look: its colours come from the website theme, not the app' },
  { file: 'campaigns/chat/chat.css', prop: 'any', token: '--chat-*', reason: "the chat teaser shows the practice's own chat colours, set inline from its theme" },
  { file: 'src/styles.css', prop: 'color', token: '--accent-2', reason: 'the icon on the inverse toast (the selector ends in svg): a graphic held to 3:1' },
];

/**
 * `color:` takes text tokens only; `background` and `background-color` take ground, tint and fill tokens, and
 * transparent, none and inherit. Every var() of the value is judged, so a color-mix is held to the same lists.
 * `file` (relative to web/) scopes the allow-list; the self-test input has none.
 */
export function pairingHits(css: string, file = ''): string[] {
  const hits: string[] = [];
  for (const { selector, body } of cssRules(css)) {
    for (const m of body.matchAll(/(?<![\w-])(color|background(?:-color)?):\s*([^;]+)/g)) {
      const prop = m[1] === 'color' ? 'color' : 'background';
      const value = m[2]!.trim();
      const tokens = [...value.matchAll(/var\(\s*(--[\w-]+)/g)].map((t) => t[1]!);
      // currentColor is a keyword that is not a token, so it is judged like one.
      if (/\bcurrentColor\b/i.test(value) && !(prop === 'color' && /^currentColor$/i.test(value))) tokens.push('currentColor');
      const keyword = /^(?:inherit|currentColor)$/i.test(value) || (prop === 'color' ? value === 'transparent' : /^(?:transparent|none|inherit)$/.test(value));
      const bad = tokens.filter((token) => {
        const kind = TOKEN_KINDS[token];
        const ok = prop === 'color' ? TEXT_COLOURS.has(token) || /^--series-\d$/.test(token) : kind === 'ground' || kind === 'tint' || kind === 'fill';
        const allowed = PAIRING_ALLOWED.some(
          (a) => (a.prop === 'any' || a.prop === prop) && (a.token.endsWith('*') ? token.startsWith(a.token.slice(0, -1)) : a.token === token) && file.endsWith(a.file),
        );
        return !ok && !allowed;
      });
      if (bad.length > 0 || (tokens.length === 0 && !keyword)) hits.push(`${selector} { ${prop}: ${value} }`);
    }
  }
  return hits;
}

describe('brand kit (FD-97)', () => {
  it('every text token meets AA on every surface it sits on, in both themes', () => {
    const surfaces = ['--bg', '--surface', '--surface-2'];
    const tints = ['--accent-50', '--accent-2-50', '--danger-50', '--warning-50', '--success-50', '--attention-50'];
    // The navy sidebar re-points --text, --muted and --accent-text to these, on its own grounds (styles.css .sidebar).
    const sidebarGrounds = ['--sidebar-bg', '--sidebar-hover', '--sidebar-active'];
    const pairs: Array<[string, string[]]> = [
      ['--text', [...surfaces, ...tints]],
      ['--muted', [...surfaces, ...tints]],
      // .big-number and .stat-tile--gold set this as text, on the surfaces.
      ['--accent-text', [...surfaces, '--accent-50']],
      ['--accent-2-text', ['--surface', '--accent-2-50']],
      ['--on-accent', ['--accent', '--accent-2', '--attention']],
      ['--attention-text', ['--bg', '--surface', '--attention-50']],
      ['--sidebar-text', sidebarGrounds],
      ['--sidebar-muted', sidebarGrounds],
      // Sky is text only on the sidebar and its hover (the avatar's tint); on the active item it is the 3:1 bar.
      ['--sidebar-marker', ['--sidebar-bg', '--sidebar-hover']],
      // On the stone page too: notices and errors sit on --bg outside the cards.
      ['--danger', ['--bg', '--surface', '--danger-50']],
      ['--warning', ['--bg', '--surface', '--warning-50']],
      ['--success', ['--bg', '--surface', '--success-50']],
    ];
    const low: string[] = [];
    for (const theme of ['light', 'dark'] as const) {
      for (const [fg, grounds] of pairs) {
        for (const ground of grounds) {
          const ratio = contrast(hex(theme, fg), hex(theme, ground));
          if (ratio < 4.5) low.push(`${theme} ${fg} on ${ground}: ${ratio.toFixed(2)}`);
        }
      }
    }
    expect(low).toEqual([]);
  });

  it('the navy sidebar re-points the general tokens to its own', () => {
    // Without these, --muted (#6b5c55) and friends would sit on navy, which no contrast pair above would see.
    const sidebar = declarations(blockAt(css, '.sidebar').body);
    expect(Object.fromEntries([...sidebar].filter(([name]) => !name.startsWith('--sidebar')))).toEqual({
      '--text': 'var(--sidebar-text)',
      '--muted': 'var(--sidebar-muted)',
      '--surface': 'var(--sidebar-hover)',
      '--surface-2': 'var(--sidebar-hover)',
      '--border': 'var(--sidebar-border)',
      '--border-field': 'var(--sidebar-muted)',
      '--accent': 'var(--sidebar-marker)',
      '--accent-50': 'var(--sidebar-hover)',
      '--accent-text': 'var(--sidebar-marker)',
      '--focus': 'var(--sidebar-marker)',
    });
  });

  it('the dark and system-dark blocks hold the same values', () => {
    expect(THEMES.dark.size).toBeGreaterThan(20);
    expect([...declarations(SYSTEM_DARK.body)]).toEqual([...THEMES.dark]);
  });

  it("the kit's colors are the brand tokens", () => {
    // The Aegean palette: navy, Aegean blue, sky, whitewash stone; red stays the status red.
    expect(THEMES.light.get('--accent')).toBe('#006bbd');
    expect(THEMES.light.get('--accent-2')).toBe('#284277');
    expect(THEMES.light.get('--sidebar-bg')).toBe('#284277');
    expect(THEMES.light.get('--sidebar-marker')).toBe('#81c8ee');
    expect(THEMES.light.get('--bg')).toBe('#ede8e4');
    expect(THEMES.light.get('--danger')).toBe('#bd3629');
    expect(THEMES.dark.get('--bg')).toBe('#0b1220');
    expect(THEMES.dark.get('--accent-text')).toBe('#81c8ee');
    expect(THEMES.light.get('--brand-gradient')).toBe('linear-gradient(150deg, #284277, #006bbd)');
    expect(THEMES.dark.get('--brand-gradient')).toBe('linear-gradient(150deg, #284277, #006bbd)');
  });

  it('every font and icon the app references exists, and none loads from another origin', () => {
    const html = readFileSync(join(WEB, 'index.html'), 'utf8');
    const config = readFileSync(join(WEB, 'vite.config.ts'), 'utf8');
    const refs = new Map<string, string>(); // path under public -> where it was referenced
    const add = (ref: string, where: string) => refs.set(ref.replace(/^\//, ''), where);

    for (const m of css.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)) add(m[1]!, 'styles.css url()');
    for (const m of html.matchAll(/<link\b[^>]*\brel="(?:icon|apple-touch-icon)"[^>]*>/g)) {
      const href = /\bhref="([^"]+)"/.exec(m[0])?.[1];
      if (href) add(href, 'index.html link');
    }
    const manifest = /manifest:\s*\{[\s\S]*?\n {6}\},/.exec(config)?.[0] ?? '';
    expect(manifest, 'the manifest block in vite.config.ts').toContain('icons');
    for (const m of manifest.matchAll(/\bsrc:\s*'([^']+)'/g)) add(m[1]!, 'manifest icon');
    const assets = /includeAssets:\s*\[([^\]]*)\]/.exec(config)?.[1] ?? '';
    for (const m of assets.matchAll(/'([^']+)'/g)) add(m[1]!, 'includeAssets');
    for (const file of walk(SRC).filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f))) {
      for (const m of readFileSync(file, 'utf8').matchAll(/['"`](\/(?:brand|fonts)\/[^'"`]+)['"`]/g)) add(m[1]!, relative(WEB, file));
    }

    expect([...refs.keys()].filter((p) => p.endsWith('.woff2')).length).toBeGreaterThanOrEqual(5);
    expect([...refs.keys()]).toContain('brand/mr-mark-256.png');
    // Five fonts, the mark, and the five icons (favicon, apple-touch, 192, 512, maskable).
    expect(refs.size).toBeGreaterThanOrEqual(11);
    const problems = [...refs].flatMap(([path, where]) => {
      if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(path)) return [`${where}: ${path} is another origin`];
      if (!existsSync(join(PUBLIC, path)) || !statSync(join(PUBLIC, path)).isFile()) return [`${where}: public/${path} is missing`];
      return [];
    });
    for (const [name, text] of [['styles.css', css], ['index.html', html], ['the manifest', manifest]] as const) {
      if (/https?:\/\//i.test(text)) problems.push(`${name} holds an http(s):// address`);
    }
    expect(problems).toEqual([]);
  });

  it('fill tokens are never text colours', () => {
    // --on-accent sits on --accent and --accent-2, so those are fills; text takes --accent-text / --accent-2-text.
    // An icon stroke (a selector part that ends in svg) is a graphic, held to 3:1 rather than 4.5, so it is skipped.
    const hits = walk(SRC)
      .filter((f) => f.endsWith('.css'))
      .flatMap((file) => fillTextHits(readFileSync(file, 'utf8')).map((hit) => `${relative(WEB, file)}: ${hit}`));
    expect(hits).toEqual([]);
  });

  it('fillTextHits catches a text part beside an svg part', () => {
    expect(fillTextHits('.price, .toast svg { color: var(--accent) }')).toHaveLength(1);
    expect(fillTextHits('.toast svg { color: var(--accent) }')).toEqual([]);
    expect(fillTextHits('.price { color: var(--accent-text) }')).toEqual([]);
  });

  it('colours pair with their kind of token', () => {
    // The map and the light block name the same tokens, so a new token cannot slip in unclassed.
    expect([...THEMES.light.keys()].sort()).toEqual(Object.keys(TOKEN_KINDS).sort());
    expect(PAIRING_ALLOWED.length).toBeLessThanOrEqual(10);
    expect(PAIRING_ALLOWED.every((entry) => entry.reason.length > 20)).toBe(true);
    const hits = walk(SRC)
      .filter((f) => f.endsWith('.css'))
      .flatMap((file) => pairingHits(readFileSync(file, 'utf8'), relative(WEB, file)).map((hit) => `${relative(WEB, file)}: ${hit}`));
    expect(hits).toEqual([]);
    // Planted inputs: a ground as a text colour, a text token as a ground, and a token the map does not class.
    expect(pairingHits('.x { color: var(--surface) }')).toHaveLength(1);
    expect(pairingHits('.x { background: var(--accent-text) }')).toHaveLength(1);
    expect(pairingHits('.x { color: var(--nope) }')).toHaveLength(1);
    expect(pairingHits('.x { color: var(--text); background: var(--surface) }')).toEqual([]);
    expect(pairingHits('.x { color: inherit; background-color: transparent }')).toEqual([]);
  });

  it('the apple touch icon is opaque', () => {
    // iOS fills transparent pixels with black, so the icon is full-bleed RGB and iOS applies its own rounded mask.
    const png = readFileSync(join(PUBLIC, 'apple-touch-icon.png'));
    expect(png.subarray(1, 4).toString('latin1')).toBe('PNG');
    expect({ width: png.readUInt32BE(16), height: png.readUInt32BE(20), colorType: png[25] }).toEqual({
      width: 180,
      height: 180,
      colorType: 2,
    });
  });

  it('no color literal outside the token blocks', () => {
    // The three token blocks are cut out of styles.css; everything else, in every css, tsx and ts file, is scanned.
    const cuts = [LIGHT, DARK, MEDIA].sort((a, b) => b.start - a.start);
    let rest = css;
    for (const cut of cuts) rest = rest.slice(0, cut.start) + rest.slice(cut.end);
    const sources = new Map<string, string>([['styles.css', rest]]);
    for (const file of walk(SRC)) {
      if (file.endsWith('styles.css') || !/\.(css|tsx?)$/.test(file) || /\.test\.tsx?$/.test(file)) continue;
      sources.set(relative(WEB, file), readFileSync(file, 'utf8'));
    }
    expect(sources.size).toBeGreaterThan(30);
    const LITERAL = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|oklch|oklab|lab|lch)\(/i;
    const hits = [...sources].flatMap(([name, text]) =>
      text.split('\n').flatMap((line, i) => (LITERAL.test(line) ? [`${name}:${i + 1}: ${line.trim()}`] : [])),
    );
    expect(hits).toEqual([]);
  });
});
