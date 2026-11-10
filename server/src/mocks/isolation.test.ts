import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('..', import.meta.url));
const MOCKS = join(SRC, 'mocks');
const ALLOWED_FROM_MOCKS = [MOCKS, join(SRC, 'lib'), join(SRC, 'integrations', 'contracts')];

// Read from disk at run time on every call: no import glob, so a file added later is seen.
function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sourceFiles(p);
    return /\.[cm]?[tj]sx?$/.test(name) && !/\.test\.[cm]?[tj]sx?$/.test(name) ? [p] : [];
  });
}

/** Every module specifier a source text imports, re-exports or imports dynamically (comments are not code). */
export function importSpecifiers(source: string): string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
  const found: string[] = [];
  const patterns = [
    /\b(?:import|export)\b[^'"`;]*?\bfrom\s*(['"`])([^'"`]+)\1/g, // import x from 'a';  export * from 'a'; also multi-line
    /\bimport\s*(['"`])([^'"`]+)\1/g, // import 'a';
    /\bimport\s*\(\s*(['"`])([^'"`]+)\1/g, // import('a')
    /\brequire\s*\(\s*(['"`])([^'"`]+)\1/g, // require('a')
  ];
  for (const re of patterns) for (const m of code.matchAll(re)) found.push(m[2] as string);
  return found;
}

const inside = (file: string, dirs: string[]): boolean => dirs.some((d) => file === d || file.startsWith(d + sep));

describe('the mocks process stays apart from the app', () => {
  it('the scan sees every way of importing', () => {
    const src = [
      "import { a } from './a.js';",
      "import type { B } from '../b.js';",
      "export * from './c.js';",
      "export { d } from './d.js';",
      "import './e.js';",
      "const f = await import('./f.js');",
      "import {\n  h,\n  i,\n} from './h.js';",
      "// import { x } from './commented.js';",
      "/* import { y } from './blocked.js'; */",
      "import { z } from 'zod';",
    ].join('\n');
    expect(importSpecifiers(src).sort()).toEqual(['./a.js', '../b.js', './c.js', './d.js', './e.js', './f.js', './h.js', 'zod'].sort());
  });

  it('app code never imports the mocks', () => {
    expect(existsSync(join(MOCKS, 'main.ts')), 'server/src/mocks/main.ts exists').toBe(true);
    const offenders: string[] = [];
    for (const file of sourceFiles(SRC)) {
      if (inside(file, [MOCKS])) continue;
      for (const spec of importSpecifiers(readFileSync(file, 'utf8'))) {
        if (!spec.startsWith('.')) continue;
        if (inside(resolve(dirname(file), spec), [MOCKS])) offenders.push(`${relative(SRC, file)} -> ${spec}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('the mocks import only lib, integrations/contracts and packages', () => {
    expect(existsSync(join(MOCKS, 'main.ts')), 'server/src/mocks/main.ts exists').toBe(true);
    const files = sourceFiles(MOCKS);
    // The FD-8 generator lives in the folder this test guards.
    expect(files.map((f) => relative(MOCKS, f).split(sep).join('/'))).toContain('dentrix/generate.ts');
    const offenders: string[] = [];
    for (const file of files) {
      for (const spec of importSpecifiers(readFileSync(file, 'utf8'))) {
        if (!spec.startsWith('.')) continue;
        if (!inside(resolve(dirname(file), spec), ALLOWED_FROM_MOCKS)) offenders.push(`${relative(SRC, file)} -> ${spec}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
