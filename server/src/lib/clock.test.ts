import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { atPracticeTime, fromRealMs, now, nowIso, nowMs, realNowMs, setClockForTests, setDemoOffsetMs } from './clock.js';

const SRC = fileURLToPath(new URL('..', import.meta.url));
const DAY = 86_400_000;

afterEach(() => {
  setClockForTests(null);
  setDemoOffsetMs(0);
});

// Wall-clock reads: every way to ask the machine what time it is. performance.now() and process.hrtime
// are allowed: they time durations and never produce a date.
const WALL_CLOCK_READS: RegExp[] = [
  /\bnew\s+Date\s*\(\s*\)/, // new Date(), also broken over lines
  /\bnew\s+Date\b(?!\s*\()/, // new Date;  new Date)  new Date,
  /(?<![.\w$])(?<!\bnew\s+)Date\s*\(/, // Date() without new returns the current time as a string
  /(?<![.\w$])Date\s*\.\s*now\b/, // Date.now(), and Date.now passed as a reference
  /(?<![.\w$])Date\s*\[\s*['"`]now['"`]\s*\]/, // Date['now']
];

/** 1-based line numbers of the wall-clock reads in a source text (comments are not code). */
export function wallClockReads(source: string): number[] {
  // Blank out comments but keep newlines, so line numbers stay right.
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, (m, lead: string) => lead + ' '.repeat(m.length - lead.length));
  const lines = new Set<number>();
  for (const re of WALL_CLOCK_READS) {
    for (const m of code.matchAll(new RegExp(re.source, 'g'))) lines.add(code.slice(0, m.index).split('\n').length);
  }
  return [...lines].sort((a, b) => a - b);
}

// The allowlist: clock.ts is the one module that reads the wall clock. Nothing else (the fake sockets
// and the mocks included) is exempt; test files are not scanned because their assertions may read it.
const ALLOWED = new Set(['lib/clock.ts']);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sourceFiles(p);
    return /\.[cm]?[tj]sx?$/.test(name) && !/\.test\.[cm]?[tj]sx?$/.test(name) ? [p] : [];
  });
}

describe('the clock', () => {
  it('no wall-clock reads outside clock.ts', () => {
    const hits: string[] = [];
    for (const file of sourceFiles(SRC)) {
      const rel = relative(SRC, file).split(sep).join('/');
      if (ALLOWED.has(rel)) continue;
      for (const line of wallClockReads(readFileSync(file, 'utf8'))) hits.push(`${rel}:${line}`);
    }
    expect(hits).toEqual([]);
  });

  it('the scan sees every way of reading the wall clock, and nothing else', () => {
    const reads = [
      'const a = Date.now();',
      'const a = [1].map(Date.now);',
      'const f = Date.now;',
      "const a = Date['now']();",
      'const a = new Date();',
      'const a = new Date( );',
      'const a = new Date;',
      'const a = (new Date);',
      'const a = [new Date, 1];',
      'const a = new Date\n  ();',
      'const a = Date();',
      'const a = String(Date());',
    ];
    // A read is reported on the line where it starts.
    for (const src of reads) expect(wallClockReads(src), src).toEqual([1]);
    const clean = [
      'const a = new Date(ms);',
      "const a = new Date('2026-11-10T14:00:00Z');",
      'const a = new Date\n  (ms);',
      'const a = Date.UTC(2026, 10, 10);',
      "const a = Date.parse('2026-11-10');",
      'const a = performance.now();',
      'const a = process.hrtime.bigint();',
      'const a = clock.Date();',
      '// Date.now() in a comment',
      '/* new Date() in a block comment */',
      '/**\n * new Date() in a doc comment\n */',
      "const url = 'https://example.com'; // not Date.now()",
      'type D = Date;',
      'const a: Date = x;',
    ];
    for (const src of clean) expect(wallClockReads(src), src).toEqual([]);
    expect(wallClockReads('a\nb\nconst x = Date.now();\nc\nnew Date()')).toEqual([3, 5]);
  });

  it('scans the source file kinds a wall-clock read could hide in', () => {
    const kinds = ['a.ts', 'a.tsx', 'a.mts', 'a.cts', 'a.js', 'a.mjs', 'a.cjs', 'a.jsx'];
    const dir = mkdtempSync(join(tmpdir(), 'clock-scan-'));
    try {
      for (const k of kinds) writeFileSync(join(dir, k), 'export const x = 1;');
      writeFileSync(join(dir, 'a.test.ts'), 'x');
      writeFileSync(join(dir, 'a.d.json'), 'x');
      expect(sourceFiles(dir).map((f) => relative(dir, f)).sort()).toEqual([...kinds].sort());
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a demo offset moves now() but not realNowMs()', () => {
    const T = Date.parse('2026-11-10T14:00:00.000Z');
    setClockForTests(() => T);
    setDemoOffsetMs(3 * DAY);
    expect(now().getTime()).toBe(T + 3 * DAY);
    expect(nowMs()).toBe(T + 3 * DAY);
    expect(realNowMs()).toBe(T);
    expect(fromRealMs(T - 60_000).getTime()).toBe(T + 3 * DAY - 60_000);
  });

  it('nowIso() is UTC with milliseconds', () => {
    setClockForTests(() => Date.parse('2026-11-10T14:00:00.250Z'));
    expect(nowIso()).toBe('2026-11-10T14:00:00.250Z');
    expect(nowIso()).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  it('atPracticeTime pins now and restores it; nesting or a promise throws', () => {
    const T = Date.parse('2026-11-10T14:00:00.000Z');
    setClockForTests(() => T);
    setDemoOffsetMs(DAY);
    const at = new Date('2026-08-03T16:30:00.000Z');

    // Pinned for the call: now(), nowMs() and nowIso() agree, and real time is left alone.
    const inside = atPracticeTime(at, () => ({
      now: now().getTime(),
      ms: nowMs(),
      iso: nowIso(),
      real: realNowMs(),
    }));
    expect(inside).toEqual({ now: at.getTime(), ms: at.getTime(), iso: '2026-08-03T16:30:00.000Z', real: T });
    // Restored after the call, demo offset included.
    expect(now().getTime()).toBe(T + DAY);

    // Restored after a throw, and the throw passes through.
    expect(() =>
      atPracticeTime(at, () => {
        throw new RangeError('boom');
      }),
    ).toThrow(RangeError);
    expect(now().getTime()).toBe(T + DAY);

    // Nesting throws, also for the same instant, and leaves the outer pin standing, then restores.
    atPracticeTime(at, () => {
      expect(() => atPracticeTime(new Date(at.getTime() + 1000), () => 1)).toThrow(/nest/i);
      expect(() => atPracticeTime(at, () => 1)).toThrow(/nest/i);
      expect(now().getTime()).toBe(at.getTime());
    });
    expect(now().getTime()).toBe(T + DAY);

    // A promise (any thenable) throws, and the clock is restored.
    expect(() => atPracticeTime(at, () => Promise.resolve(1) as unknown as number)).toThrow(/promise|thenable/i);
    expect(() => atPracticeTime(at, () => ({ then: () => undefined }) as unknown as number)).toThrow(/promise|thenable/i);
    expect(now().getTime()).toBe(T + DAY);
    // The next call still works.
    expect(atPracticeTime(at, () => now().getTime())).toBe(at.getTime());

    // An invalid date is refused rather than pinned.
    expect(() => atPracticeTime(new Date(Number.NaN), () => 1)).toThrow(RangeError);
    expect(now().getTime()).toBe(T + DAY);
  });
});
