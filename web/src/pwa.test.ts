// The service worker never caches the API or the webhooks: patient data must never sit in Cache Storage. Workbox only
// caches at run time what a `runtimeCaching` entry names, and vite.config.ts has none today. This reads the config as
// text, so an entry added later is judged here: each `urlPattern` is evaluated against the paths and full URLs of both
// prefixes, and a pattern this test cannot evaluate (a function, a string) fails as unprovable.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const CONFIG = fileURLToPath(new URL('../vite.config.ts', import.meta.url));

/**
 * The source with comments blanked, so a comment cannot hide or fake an entry. A comment starts at the start of a line
 * or after a space, which leaves the `**\/*.js` of a glob and the `//` inside a URL or a regex alone.
 */
function code(): string {
  return readFileSync(CONFIG, 'utf8')
    .replace(/(^|\s)\/\*[\s\S]*?\*\//g, '$1')
    .replace(/(^|\s)\/\/.*$/gm, '$1');
}

/** The text of the bracketed value that follows `key:`, or null when the key is absent. */
function valueOf(src: string, key: string): string | null {
  const at = src.search(new RegExp(`\\b${key}\\s*:`));
  if (at < 0) return null;
  const open = src.slice(at).search(/[[{(]/) + at;
  const pairs: Record<string, string> = { '[': ']', '{': '}', '(': ')' };
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    const c = src[i]!;
    if (c in pairs) depth += 1;
    else if (c === ']' || c === '}' || c === ')') depth -= 1;
    if (depth === 0) return src.slice(open, i + 1);
  }
  throw new Error(`unbalanced ${key}`);
}

const PROBES = ['/api/patients', '/api/conversations/1', '/webhooks/twilio', 'https://app.example.com/api/patients', 'https://app.example.com/webhooks/twilio'];

describe('the service worker', () => {
  it('no runtime cache can match /api/ or /webhooks/', () => {
    const src = code();
    const caches = valueOf(src, 'runtimeCaching');
    if (caches === null) return; // nothing is cached at run time: the shell is precached and the rest goes to the network
    // Every entry is a `urlPattern` that is a regex literal, so it can be evaluated here.
    const patterns = [...caches.matchAll(/urlPattern\s*:\s*(\/(?:\\.|\[(?:\\.|[^\]\\])*\]|[^/\\\n[])+\/[a-z]*)/g)].map((m) => m[1]!);
    const entries = (caches.match(/urlPattern\s*:/g) ?? []).length;
    expect(patterns.length, 'a urlPattern this test cannot evaluate (not a regex literal)').toBe(entries);
    expect(entries, 'runtimeCaching with no urlPattern').toBeGreaterThan(0);
    const hits = patterns.flatMap((literal) => {
      const body = literal.slice(1, literal.lastIndexOf('/'));
      const flags = literal.slice(literal.lastIndexOf('/') + 1);
      const re = new RegExp(body, flags);
      return PROBES.filter((p) => re.test(p)).map((p) => `${literal} matches ${p}`);
    });
    expect(hits).toEqual([]);
  });

  it('the offline shell never answers a navigation to /api/ or /webhooks/', () => {
    const deny = valueOf(code(), 'navigateFallbackDenylist') ?? '';
    expect(deny).toContain('/^\\/api\\//');
    expect(deny).toContain('/^\\/webhooks\\//');
  });
});
