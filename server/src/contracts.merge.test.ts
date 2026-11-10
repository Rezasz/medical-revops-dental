import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const FILES = ['.gitattributes', 'server/src/contracts.ts', 'server/src/routes/index.ts'];
const made: string[] = [];
let dir = '';
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

function freshDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}

/** Git's environment without any inherited GIT_* variable (GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE, ... would point git
 * at another repository, as they do inside a hook), then the two config overrides. */
function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) if (!key.startsWith('GIT_')) env[key] = value;
  return { ...env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
}

function gitIn(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
    cwd,
    encoding: 'utf8',
    env: gitEnv(),
  });
}

function git(...args: string[]): string {
  return gitIn(dir, ...args);
}

function lastIndex(rows: string[], match: (row: string) => boolean): number {
  for (let i = rows.length - 1; i >= 0; i--) if (match(rows[i] ?? '')) return i;
  throw new Error('no line matches');
}

/** Add `lines` right after the last row that matches: the end of an import or export list. */
function addAfterLast(rows: string[], match: (row: string) => boolean, lines: string[]): void {
  rows.splice(lastIndex(rows, match) + 1, 0, ...lines);
}

/** Add `lines` right before the first row equal to `closer`: the end of an entry list. */
function addBefore(rows: string[], closer: string, lines: string[]): void {
  const at = rows.indexOf(closer);
  if (at < 0) throw new Error(`no line equals ${closer}`);
  rows.splice(at, 0, ...lines);
}

function edit(file: string, change: (rows: string[]) => void): void {
  const path = join(dir, file);
  const rows = readFileSync(path, 'utf8').split('\n');
  change(rows);
  writeFileSync(path, rows.join('\n'));
}

function addArea(name: string, Name: string, NAME: string): void {
  edit('server/src/contracts.ts', (rows) => {
    addAfterLast(rows, (r) => r.startsWith('export * from '), [`export * from './contracts/${name}.js';`]);
    addAfterLast(rows, (r) => r.startsWith('import { ') && r.includes("from './contracts/"), [
      `import { ${NAME}_ROUTES, type ${Name}Api } from './contracts/${name}.js';`,
    ]);
    addBefore(rows, '  EmptyApi {}', [`  ${Name}Api,`]);
    addBefore(rows, '] as const satisfies readonly ApiRoute[];', [`  ...${NAME}_ROUTES,`]);
  });
  edit('server/src/routes/index.ts', (rows) => {
    addAfterLast(rows, (r) => r.startsWith('import '), [`import { ${name}Routes } from './${name}.js';`]);
    addBefore(rows, '];', [`  ${name}Routes,`]);
  });
}

const count = (text: string, needle: string): number => text.split(needle).length - 1;

/** Run the two-branch merge in a fresh temp repository; the assertions on the merged files are inside. */
function mergeTwoAreas(): void {
  dir = freshDir('contracts-merge-');
  const attributes = (() => {
    try {
      return readFileSync(join(REPO, '.gitattributes'), 'utf8');
    } catch {
      return '';
    }
  })();
  const attributeLines = attributes.split('\n').map((line) => line.trim());
  for (const line of [
    'server/src/contracts.ts merge=union',
    'server/src/routes/index.ts merge=union',
    'web/src/app/routes.tsx merge=union',
    'web/src/app/nav.ts merge=union',
  ]) {
    expect(attributeLines, `.gitattributes has ${line}`).toContain(line);
  }
  for (const f of FILES) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    copyFileSync(join(REPO, f), join(dir, f));
  }
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');

  git('checkout', '-q', '-b', 'a');
  addArea('alpha', 'Alpha', 'ALPHA');
  git('commit', '-q', '-am', 'alpha');
  git('checkout', '-q', 'main');
  git('checkout', '-q', '-b', 'b');
  addArea('beta', 'Beta', 'BETA');
  git('commit', '-q', '-am', 'beta');
  git('checkout', '-q', 'a');

  // execFileSync throws on a non-zero exit, so a conflict fails the test here.
  git('merge', '--no-edit', 'b');

  const barrel = readFileSync(join(dir, 'server/src/contracts.ts'), 'utf8');
  const reg = readFileSync(join(dir, 'server/src/routes/index.ts'), 'utf8');
  for (const [n, N, NN] of [
    ['alpha', 'Alpha', 'ALPHA'],
    ['beta', 'Beta', 'BETA'],
  ] as const) {
    expect(count(barrel, `export * from './contracts/${n}.js';`)).toBe(1);
    expect(count(barrel, `import { ${NN}_ROUTES, type ${N}Api } from './contracts/${n}.js';`)).toBe(1);
    expect(count(barrel, `  ${N}Api,\n`)).toBe(1);
    expect(count(barrel, `  ...${NN}_ROUTES,\n`)).toBe(1);
    expect(count(reg, `import { ${n}Routes } from './${n}.js';`)).toBe(1);
    expect(count(reg, `  ${n}Routes,\n`)).toBe(1);
  }
  expect(git('status', '--porcelain')).toBe('');
}

describe('union merge of the list files', () => {
  it('two branches that each add an area merge without conflicts', () => {
    mergeTwoAreas();
  });

  it('leaves the repository named by an inherited GIT_DIR untouched', () => {
    const decoy = freshDir('contracts-merge-decoy-');
    gitIn(decoy, 'init', '-q', '-b', 'trunk');
    writeFileSync(join(decoy, 'keep.txt'), 'keep\n');
    gitIn(decoy, 'add', '-A');
    gitIn(decoy, 'commit', '-q', '-m', 'decoy base');
    // A pending change in the decoy's work tree, so a leaked `git add -A` + `git commit` has something to commit.
    writeFileSync(join(decoy, 'pending.txt'), 'pending\n');
    const snapshot = (): string =>
      [gitIn(decoy, 'rev-parse', 'HEAD'), gitIn(decoy, 'rev-list', '--count', '--all'), gitIn(decoy, 'branch', '--list'), gitIn(decoy, 'status', '--porcelain')].join('|');
    const before = snapshot();

    const saved = { GIT_DIR: process.env.GIT_DIR, GIT_WORK_TREE: process.env.GIT_WORK_TREE };
    let failure: unknown;
    process.env.GIT_DIR = join(decoy, '.git');
    process.env.GIT_WORK_TREE = decoy;
    try {
      mergeTwoAreas();
    } catch (error) {
      failure = error;
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }

    expect(snapshot(), 'the decoy repository changed').toBe(before);
    expect(failure, 'the merge case failed').toBeUndefined();
  });
});
