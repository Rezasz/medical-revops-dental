import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { API_ROUTES } from './contracts.js';

const AREA_DIR = fileURLToPath(new URL('./contracts/', import.meta.url));
const BARREL = readFileSync(fileURLToPath(new URL('./contracts.ts', import.meta.url)), 'utf8');

function areaFiles(): string[] {
  try {
    return readdirSync(AREA_DIR).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
  } catch {
    return [];
  }
}

describe('contracts barrel', () => {
  it('every area file is wired into the barrel', async () => {
    const files = areaFiles();
    expect(files.length).toBeGreaterThanOrEqual(10);
    const registered = new Set<string>(API_ROUTES);
    for (const file of files) {
      const area = basename(file, '.ts');
      expect(BARREL, `${area}: export line`).toContain(`export * from './contracts/${area}.js';`);
      // A run-time URL, not a template: Vite globs a template import when it compiles this file and vitest's
      // module cache keeps that compiled glob, so an area file added later would be reported as unknown.
      const mod = (await import(/* @vite-ignore */ pathToFileURL(join(AREA_DIR, file)).href)) as Record<string, unknown>;
      for (const [name, value] of Object.entries(mod)) {
        if (!name.endsWith('_ROUTES')) continue;
        expect(Array.isArray(value), `${area}: ${name} is an array`).toBe(true);
        for (const route of value as string[]) {
          expect(registered.has(route), `${area}: ${route} is in API_ROUTES`).toBe(true);
        }
        // An area with routes also feeds the Api interface through its import line.
        expect(BARREL, `${area}: ${name} import line`).toContain(`import { ${name}, type `);
      }
    }
  });

  it('API_ROUTES has no duplicates', () => {
    const seen = new Set<string>();
    const dupes = API_ROUTES.filter((r) => (seen.has(r) ? true : (seen.add(r), false)));
    expect(dupes).toEqual([]);
    expect(API_ROUTES.length).toBeGreaterThan(0);
  });

  // The union merge driver keeps both sides when two branches touch the same line, so a list line can be doubled
  // without a conflict. Duplicated route entries are caught elsewhere; this covers all four lists.
  it("no line of the barrel's four lists appears twice", () => {
    const rows = BARREL.split('\n');
    const extendsAt = rows.findIndex((r) => r.startsWith('export interface Api extends'));
    const extendsEnd = rows.findIndex((r, i) => i > extendsAt && r.endsWith('{}'));
    expect(extendsAt, 'Api extends list found').toBeGreaterThanOrEqual(0);
    const lists: Record<string, string[]> = {
      'export * lines': rows.filter((r) => r.startsWith('export * from ')),
      'import lines': rows.filter((r) => r.startsWith('import { ') && r.includes("from './contracts/")),
      'Api extends entries': rows.slice(extendsAt + 1, extendsEnd + 1),
      'route spreads': rows.filter((r) => /^\s*\.\.\.[A-Z_]+_ROUTES,$/.test(r)),
    };
    for (const [name, list] of Object.entries(lists)) {
      expect(list.length, `${name}: found`).toBeGreaterThan(0);
      const seen = new Set<string>();
      const dupes = list.filter((r) => (seen.has(r) ? true : (seen.add(r), false)));
      expect(dupes, `${name}: repeated lines`).toEqual([]);
    }
  });
});
