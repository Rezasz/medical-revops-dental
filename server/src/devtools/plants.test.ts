import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  applyPlant,
  applyPlantBytes,
  classifyVitestJson,
  parsePlants,
  resolveRepoFile,
  runPlants,
  scrubCaptureRoot,
  vitestInvocation,
  type Plant,
  type RunnerDeps,
} from './plants.js';

// Each fixture is a report written by a real `vitest run --reporter=json` (see fixtures/), not typed by hand.
const FIXTURES = new URL('./fixtures/', import.meta.url);
function fixtureText(name: string): string {
  return readFileSync(new URL(`${name}.json`, FIXTURES), 'utf8');
}
function fixture(name: string): unknown {
  return JSON.parse(fixtureText(name));
}

describe('classifyVitestJson', () => {
  it('classifies captured reports', () => {
    expect(classifyVitestJson(fixture('vitest-assertion-failure'))).toEqual({
      outcome: 'caught',
      failing: ['compares numbers'],
    });
    expect(classifyVitestJson(fixture('vitest-pass'))).toEqual({ outcome: 'missed', failing: [] });
    expect(classifyVitestJson(fixture('vitest-type-error'))).toEqual({
      outcome: 'broken',
      failing: ['reads a missing property'],
    });
    expect(classifyVitestJson(fixture('vitest-import-failure')).outcome).toBe('broken');
    expect(classifyVitestJson(fixture('vitest-no-tests')).outcome).toBe('broken');
  });

  it('treats a file that failed without a failing test as broken', () => {
    // A failing beforeAll: the file failed, its only test was skipped.
    expect(classifyVitestJson(fixture('vitest-before-all-failure'))).toEqual({
      outcome: 'broken',
      failing: ['server ready: expected 2 to be 3 // Object.is equality'],
    });
  });

  it('counts a rejects check whose promise resolved as caught, and a failed resolves check as broken', () => {
    // vitest 5 writes the first as a plain `Error`, though the code did not refuse: a test caught the plant.
    expect(classifyVitestJson(fixture('vitest-rejects-failure'))).toEqual({
      outcome: 'caught',
      failing: ['refuses a forged token'],
    });
    // The second's promise may have rejected with a thrown error, which says the plant broke the code.
    expect(classifyVitestJson(fixture('vitest-resolves-failure'))).toEqual({
      outcome: 'broken',
      failing: ['approves a valid token'],
    });
  });

  it('treats a missing or malformed report as broken', () => {
    expect(classifyVitestJson(undefined).outcome).toBe('broken');
    expect(classifyVitestJson({ testResults: 'nope' }).outcome).toBe('broken');
  });
});

describe('fixtures', () => {
  it('carry no local paths', () => {
    const names = readdirSync(FIXTURES).filter((n) => n.endsWith('.json'));
    expect(names.length).toBeGreaterThanOrEqual(6);
    for (const name of names) {
      const text = readFileSync(new URL(name, FIXTURES), 'utf8');
      expect(text, name).not.toContain('/Users/');
      expect(text, name).toContain('<repo>');
    }
  });

  it('scrubs the capture root in both its plain and file URL forms only', () => {
    const root = '/Users/someone/My Repo/wt';
    const text =
      '{"name":"/Users/someone/My Repo/wt/server/a.test.ts","m":"at file:///Users/someone/My%20Repo/wt/node_modules/x.js:1:2' +
      ' and /Users/someone/other/b.ts"}';
    expect(scrubCaptureRoot(text, root)).toBe(
      '{"name":"<repo>/server/a.test.ts","m":"at file:///<repo>/node_modules/x.js:1:2 and /Users/someone/other/b.ts"}',
    );
    expect(scrubCaptureRoot(text, `${root}/`)).toBe(scrubCaptureRoot(text, root));
  });
});

describe('plant helpers', () => {
  it('applies a plant only when find occurs exactly once', () => {
    expect(applyPlant('a $1 b', '$1', '$&$&')).toEqual({ ok: true, text: 'a $&$& b' });
    expect(applyPlant('x x', 'x', 'y')).toEqual({ ok: false, count: 2 });
    expect(applyPlant('abc', 'z', 'y')).toEqual({ ok: false, count: 0 });
  });

  it('applies a plant on bytes and leaves every other byte alone', () => {
    // A BOM, an invalid UTF-8 byte and a CRLF must survive a utf8 round trip that would mangle them.
    const source = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from('const a = 1;\r\n'),
      Buffer.from([0xff, 0xfe]),
      Buffer.from('\r\nconst b = 2;\n'),
    ]);
    const planted = applyPlantBytes(source, 'const b = 2;', 'const b = 3;');
    expect(planted.ok).toBe(true);
    if (!planted.ok) return;
    const expected = Buffer.from(source);
    expected.write('3', source.indexOf('2;\n'));
    expect(planted.bytes.equals(expected)).toBe(true);
    expect(applyPlantBytes(source, 'const', 'x')).toEqual({ ok: false, count: 2 });
  });

  it('runs a test with its own package', () => {
    expect(vitestInvocation('server/src/assistant/guardrails/detect.test.ts')).toEqual({
      pkg: 'server',
      path: 'src/assistant/guardrails/detect.test.ts',
    });
    expect(vitestInvocation('web/src/app/App.test.tsx')).toEqual({ pkg: 'web', path: 'src/app/App.test.tsx' });
    expect(vitestInvocation('tests/e2e/a.spec.ts')).toBeNull();
    expect(vitestInvocation('server/../etc/passwd')).toBeNull();
  });

  it('refuses test paths that would reach vitest as flags', () => {
    for (const test of ['server/--passWithNoTests', 'server/-t', 'web/src/-u/a.test.ts', 'server/src/--a.test.ts']) {
      expect(vitestInvocation(test), test).toBeNull();
    }
  });

  it('parses every committed plants file', () => {
    // The milestone gate runs every file, and the runner runs none of a file it cannot parse.
    const dir = new URL('../../../plants/', import.meta.url);
    const files = readdirSync(dir).filter((f) => f.endsWith('.plants.json'));
    expect(files).toContain('proposals.plants.json');
    for (const f of files) {
      const raw: unknown = JSON.parse(readFileSync(new URL(f, dir), 'utf8'));
      expect(() => parsePlants(raw), f).not.toThrow();
    }
  });

  it('reads the committed guardrail plants file', () => {
    const raw: unknown = JSON.parse(
      readFileSync(new URL('../../../plants/guardrails.plants.json', import.meta.url), 'utf8'),
    );
    const plants = parsePlants(raw);
    expect(plants.length).toBeGreaterThanOrEqual(4);
    expect(new Set(plants.map((p) => p.id)).size).toBe(plants.length);
    for (const plant of plants) {
      // Every plant must apply cleanly, or the reviewer's run reports it broken.
      const source = readFileSync(new URL(`../../../${plant.file}`, import.meta.url), 'utf8');
      expect(applyPlant(source, plant.find, plant.replace).ok, plant.id).toBe(true);
      expect(vitestInvocation(plant.test), plant.id).not.toBeNull();
    }
    expect(() => parsePlants([{ id: 'x' }])).toThrow();
  });

  it('reads the committed calls plants file (FD-64)', () => {
    const plants = parsePlants(JSON.parse(readFileSync(new URL('../../../plants/calls.plants.json', import.meta.url), 'utf8')));
    expect(plants).toHaveLength(18);
    for (const plant of plants) {
      const source = readFileSync(new URL(`../../../${plant.file}`, import.meta.url), 'utf8');
      expect(applyPlant(source, plant.find, plant.replace).ok, plant.id).toBe(true);
      expect(plant.file.includes('.test.'), plant.id).toBe(false);
      expect(vitestInvocation(plant.test), plant.id).not.toBeNull();
      readFileSync(new URL(`../../../${plant.test}`, import.meta.url));
    }
  });

  it('every committed plant applies exactly once to its file, with a unique id and a test file that exists', () => {
    // A stale plant is reported broken by the runner only hours into a milestone gate; this finds it at once.
    const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
    const dir = new URL('../../../plants/', import.meta.url);
    const files = readdirSync(dir).filter((f) => f.endsWith('.plants.json'));
    expect(files.length).toBeGreaterThan(0);
    const firstFile = new Map<string, string>();
    const problems: string[] = [];
    for (const f of files) {
      for (const plant of parsePlants(JSON.parse(readFileSync(new URL(f, dir), 'utf8')) as unknown)) {
        const seen = firstFile.get(plant.id);
        if (seen !== undefined) problems.push(`${plant.id}: id also in ${seen} (found in ${f})`);
        else firstFile.set(plant.id, f);
        const file = resolveRepoFile(repoRoot, plant.file);
        if (file === null) problems.push(`${plant.id}: file ${plant.file} is not a file in the repo`);
        else {
          const applied = applyPlantBytes(readFileSync(file), plant.find, plant.replace);
          if (!applied.ok) problems.push(`${plant.id}: find occurs ${applied.count} times in ${plant.file}, not once`);
        }
        if (resolveRepoFile(repoRoot, plant.test) === null) problems.push(`${plant.id}: test ${plant.test} does not exist`);
      }
    }
    expect(problems).toEqual([]);
  });
});

describe('resolveRepoFile', () => {
  let repo: string;
  let outside: string;
  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'plants-repo-'));
    outside = mkdtempSync(join(tmpdir(), 'plants-outside-'));
  });
  afterEach(() => {
    rmSync(repo, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  it('returns the real path of a file inside the repo and nothing else', () => {
    mkdirSync(join(repo, 'server'));
    writeFileSync(join(repo, 'server/a.ts'), 'a');
    writeFileSync(join(outside, 'secret.ts'), 's');
    symlinkSync(join(outside, 'secret.ts'), join(repo, 'server/link.ts'));
    symlinkSync(outside, join(repo, 'server/dir-link'));
    symlinkSync(join(repo, 'server/a.ts'), join(repo, 'server/inner-link.ts'));

    expect(resolveRepoFile(repo, 'server/a.ts')).toBe(realpathSync(join(repo, 'server/a.ts')));
    expect(resolveRepoFile(repo, 'server/inner-link.ts')).toBe(realpathSync(join(repo, 'server/a.ts')));
    expect(resolveRepoFile(repo, 'server/link.ts')).toBeNull();
    expect(resolveRepoFile(repo, 'server/dir-link/secret.ts')).toBeNull();
    expect(resolveRepoFile(repo, '../x.ts')).toBeNull();
    expect(resolveRepoFile(repo, join(repo, 'server/a.ts'))).toBeNull();
    expect(resolveRepoFile(repo, 'server/missing.ts')).toBeNull();
    expect(resolveRepoFile(repo, 'server')).toBeNull();
  });
});

describe('runPlants', () => {
  const MARK = 'PLANTED';
  let repo: string;
  let calls: { path: string; planted: boolean }[];
  // Which captured report the fake vitest writes for a test path, unplanted and planted.
  let reports: Record<string, { baseline: string; planted: string }>;
  let duringRun: ((path: string) => void) | null;
  let signalled: string[];
  let signals: EventEmitter;

  const target = (): string => join(repo, 'server/src/target.ts');
  const ORIGINAL = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('export const v = 1;\r\n'), Buffer.from([0xff])]);

  function deps(): RunnerDeps {
    return {
      repoRoot: repo,
      scratch: join(repo, '.scratch'),
      signals,
      onSignal: (signal) => signalled.push(signal),
      runVitest: async (inv, reportPath) => {
        const planted = readFileSync(target()).includes(MARK);
        calls.push({ path: inv.path, planted });
        duringRun?.(inv.path);
        const pick = reports[inv.path];
        if (!pick) return;
        writeFileSync(reportPath, fixtureText(planted ? pick.planted : pick.baseline));
      },
    };
  }

  function plant(id: string, test: string, extra: Partial<Plant> = {}): Plant {
    return { id, file: 'server/src/target.ts', find: 'v = 1', replace: `v = 2 /* ${MARK} */`, test, ...extra };
  }

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'plants-run-'));
    mkdirSync(join(repo, 'server/src'), { recursive: true });
    mkdirSync(join(repo, '.scratch'));
    writeFileSync(target(), ORIGINAL);
    for (const name of ['green.test.ts', 'red.test.ts', 'setup.test.ts', 'noop.test.ts']) {
      writeFileSync(join(repo, 'server/src', name), '');
    }
    calls = [];
    duringRun = null;
    signalled = [];
    signals = new EventEmitter();
    reports = {
      'src/green.test.ts': { baseline: 'vitest-pass', planted: 'vitest-assertion-failure' },
      'src/red.test.ts': { baseline: 'vitest-assertion-failure', planted: 'vitest-assertion-failure' },
      'src/setup.test.ts': { baseline: 'vitest-pass', planted: 'vitest-before-all-failure' },
      'src/noop.test.ts': { baseline: 'vitest-pass', planted: 'vitest-pass' },
    };
  });
  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  it('counts a plant as caught only when its test was green before the plant', async () => {
    const rows = await runPlants(
      [
        plant('on-green', 'server/src/green.test.ts'),
        plant('on-green-again', 'server/src/green.test.ts'),
        plant('on-red', 'server/src/red.test.ts'),
        plant('noop', 'server/src/noop.test.ts', { replace: `v = 1 /* ${MARK} */` }),
      ],
      deps(),
    );
    expect(rows).toEqual([
      { id: 'on-green', outcome: 'caught', failing: ['compares numbers'] },
      { id: 'on-green-again', outcome: 'caught', failing: ['compares numbers'] },
      { id: 'on-red', outcome: 'broken', failing: ['baseline red'] },
      { id: 'noop', outcome: 'missed', failing: [] },
    ]);
    // One unplanted run per distinct test, before any plant; the red test is never planted.
    const baseline = calls.filter((c) => !c.planted).map((c) => c.path);
    expect(baseline).toEqual(['src/green.test.ts', 'src/red.test.ts', 'src/noop.test.ts']);
    expect(calls.slice(0, 3).every((c) => !c.planted)).toBe(true);
    expect(calls.filter((c) => c.planted).map((c) => c.path)).toEqual([
      'src/green.test.ts',
      'src/green.test.ts',
      'src/noop.test.ts',
    ]);
    expect(readFileSync(target()).equals(ORIGINAL)).toBe(true);
  });

  it('reports a failing beforeAll as broken', async () => {
    const rows = await runPlants([plant('setup', 'server/src/setup.test.ts')], deps());
    expect(rows[0]?.outcome).toBe('broken');
  });

  it('refuses flag-like, missing and out-of-repo paths without running vitest', async () => {
    writeFileSync(join(repo, '..', `${repo.split('/').pop()}-outside.ts`), 'export const v = 1;');
    symlinkSync(join(repo, '..', `${repo.split('/').pop()}-outside.ts`), join(repo, 'server/src/escape.ts'));
    try {
      const rows = await runPlants(
        [
          plant('flag', 'server/--passWithNoTests'),
          plant('no-test', 'server/src/missing.test.ts'),
          plant('escape', 'server/src/green.test.ts', { file: 'server/src/escape.ts' }),
          plant('twice', 'server/src/green.test.ts', { find: 'o' }), // in "export" and "const"
        ],
        deps(),
      );
      expect(rows.map((r) => [r.id, r.outcome])).toEqual([
        ['flag', 'broken'],
        ['no-test', 'broken'],
        ['escape', 'broken'],
        ['twice', 'broken'],
      ]);
      expect(calls.filter((c) => c.planted)).toEqual([]);
    } finally {
      rmSync(join(repo, '..', `${repo.split('/').pop()}-outside.ts`), { force: true });
    }
  });

  it('marks a test with no report as broken at baseline', async () => {
    writeFileSync(join(repo, 'server/src/silent.test.ts'), '');
    const rows = await runPlants([plant('silent', 'server/src/silent.test.ts')], deps());
    expect(rows).toEqual([{ id: 'silent', outcome: 'broken', failing: ['baseline red'] }]);
  });

  // SIGHUP: the terminal closing under a run (re-review FD-27 m1).
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    it(`restores the planted file byte for byte on ${signal}`, async () => {
      let seenPlanted = false;
      let restoredOnSignal = false;
      duringRun = () => {
        if (!readFileSync(target()).includes(MARK)) return;
        seenPlanted = true;
        signals.emit(signal);
        restoredOnSignal = readFileSync(target()).equals(ORIGINAL);
      };
      await runPlants([plant('interrupted', 'server/src/green.test.ts')], deps());
      expect(seenPlanted).toBe(true);
      expect(restoredOnSignal).toBe(true);
      expect(signalled).toEqual([signal]);
      // The runner leaves no listener behind once it is done.
      expect(signals.listenerCount('SIGINT') + signals.listenerCount('SIGTERM') + signals.listenerCount('SIGHUP')).toBe(0);
    });
  }
});
