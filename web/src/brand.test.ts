import { readdirSync, readFileSync, statSync } from 'node:fs';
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
const OLD_BRAND = /\bprima\b|lead desk|luxury|playfair|manrope|fonts\.googleapis|fonts\.gstatic|crest\.png|logo\.png|\+971/i;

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
