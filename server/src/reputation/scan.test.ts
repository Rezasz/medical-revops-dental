// FD-70's scans over the app's own source. A name built at run time ('post_' + 'reply') is out of scope by design, as
// in FD-16's scans: they catch mistakes in our own code, not evasion.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');
const rel = (file: string): string => relative(SRC, file).split(sep).join('/');

/** Every file under server/src, read now, so a file added later is scanned too. */
function files(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...files(path));
    else if (/\.(ts|mts|js|mjs)$/.test(entry.name)) out.push(path);
  }
  return out;
}

// The exclusions, each named: tests (a test file, or a worker a test runs); the mocks, which serve the tool; and the
// contract that declares it in REVIEW_TOOLS.
const isTest = (f: string): boolean => /\.test\.[a-z]+$/.test(f) || /\.worker\.mjs$/.test(f);
const isMock = (f: string): boolean => f.startsWith('mocks/');
const DECLARES_POST_REPLY = 'integrations/contracts/reviews.ts';

const appSources = (): { file: string; text: string }[] =>
  files(SRC)
    .map((f) => ({ file: rel(f), text: readFileSync(f, 'utf8') }))
    .filter(({ file }) => !isTest(file) && !isMock(file));

describe('the reputation scans', () => {
  it('post_reply appears only in reputation/post.ts', () => {
    const hits = appSources()
      .filter(({ file }) => file !== DECLARES_POST_REPLY && /\bpost_reply\b/.test(readFileSync(join(SRC, file), 'utf8')))
      .map(({ file }) => file);
    expect(hits).toEqual(['reputation/post.ts']);
    // The exclusions are what they say: the contract declares it, and the mocks serve it.
    expect(readFileSync(join(SRC, DECLARES_POST_REPLY), 'utf8')).toMatch(/\bpost_reply\b/);
    expect(readFileSync(join(SRC, 'mocks/reviews/module.ts'), 'utf8')).toMatch(/\bpost_reply\b/);
  });

  it('only the follow-up route writes review_links', () => {
    const writes = /\b(INSERT\s+(OR\s+\w+\s+)?INTO|UPDATE|DELETE\s+FROM|REPLACE\s+INTO)\s+review_links\b/i;
    expect(appSources().filter(({ text }) => writes.test(text)).map(({ file }) => file)).toEqual(['reputation/suggest.ts']);
    // In suggest.ts, only openFollowUp writes it; and only the follow-up route calls openFollowUp.
    const suggest = readFileSync(join(SRC, 'reputation/suggest.ts'), 'utf8');
    const fn = suggest.slice(suggest.indexOf('export function openFollowUp'));
    expect(writes.test(suggest.slice(0, suggest.indexOf('export function openFollowUp')))).toBe(false);
    expect(writes.test(fn)).toBe(true);
    expect(appSources().filter(({ text }) => /\bopenFollowUp\(/.test(text)).map(({ file }) => file).sort()).toEqual(['reputation/routes.ts', 'reputation/suggest.ts']);
    const routes = readFileSync(join(SRC, 'reputation/routes.ts'), 'utf8');
    expect(routes.match(/openFollowUp\(/g)).toHaveLength(1);
    expect(routes.slice(routes.indexOf("'/api/reviews/:id/follow-up'"))).toMatch(/^[^]*?openFollowUp\(/);
  });

  it('nothing under server/src/mocks is imported', () => {
    const fromMocks = /(?:from\s+|import\s*\(\s*)['"](?:\.\.?\/)+(?:[\w.-]+\/)*mocks\//;
    expect(appSources().filter(({ text }) => fromMocks.test(text)).map(({ file }) => file)).toEqual([]);
  });
});
