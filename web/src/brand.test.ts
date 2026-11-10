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

describe('brand kit (FD-97)', () => {
  it('every text token meets AA on every surface it sits on, in both themes', () => {
    const surfaces = ['--bg', '--surface', '--surface-2', '--sidebar-bg'];
    const tints = ['--accent-50', '--accent-2-50', '--danger-50', '--warning-50', '--success-50'];
    const pairs: Array<[string, string[]]> = [
      ['--text', [...surfaces, ...tints]],
      ['--muted', [...surfaces, ...tints]],
      // .big-number and .stat-tile--gold set this as text, on the surfaces.
      ['--accent-text', [...surfaces, '--accent-50']],
      ['--accent-2-text', ['--surface', '--accent-2-50']],
      ['--on-accent', ['--accent', '--accent-2']],
      ['--danger', ['--surface', '--danger-50']],
      ['--warning', ['--surface', '--warning-50']],
      ['--success', ['--surface', '--success-50']],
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

  it('the dark and system-dark blocks hold the same values', () => {
    expect(THEMES.dark.size).toBeGreaterThan(20);
    expect([...declarations(SYSTEM_DARK.body)]).toEqual([...THEMES.dark]);
  });

  it("the kit's colors are the brand tokens", () => {
    expect(THEMES.light.get('--accent')).toBe('#1d5fd6');
    expect(THEMES.light.get('--accent-2')).toBe('#0b7f99');
    expect(THEMES.light.get('--danger')).toBe('#c0392b');
    expect(THEMES.dark.get('--accent-text')).toBe('#6b9bff');
    expect(THEMES.dark.get('--accent-2-text')).toBe('#2fb8d6');
    expect(THEMES.light.get('--brand-gradient')).toBe('linear-gradient(150deg, #1d5fd6, #0b7f99)');
    expect(THEMES.dark.get('--brand-gradient')).toBe('linear-gradient(150deg, #1d5fd6, #0b7f99)');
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
    // An icon stroke (a rule whose selector ends in svg) is a graphic, held to 3:1 rather than 4.5, so it is skipped.
    const hits: string[] = [];
    for (const file of walk(SRC).filter((f) => f.endsWith('.css'))) {
      const text = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      for (const rule of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const selector = rule[1]!.trim().replace(/\s+/g, ' ');
        if (/svg$/.test(selector)) continue;
        for (const m of rule[2]!.matchAll(/(?<![\w-])color:\s*var\(--accent(?:-2)?\)/g)) {
          hits.push(`${relative(WEB, file)}: ${selector} { ${m[0]} }`);
        }
      }
    }
    expect(hits).toEqual([]);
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
