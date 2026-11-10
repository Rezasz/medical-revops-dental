import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ROUTE_MODULES } from './index.js';

const ROUTES_DIR = fileURLToPath(new URL('./', import.meta.url));

describe('route registry', () => {
  it('every route module is registered', async () => {
    const files = readdirSync(ROUTES_DIR).filter(
      (f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && f !== 'index.ts',
    );
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      // A run-time URL, not a template: Vite globs a template import when it compiles this file and vitest's
      // module cache keeps that compiled glob, so a route module added later would be reported as unknown.
      const mod = (await import(/* @vite-ignore */ pathToFileURL(join(ROUTES_DIR, file)).href)) as Record<string, unknown>;
      const fns = Object.entries(mod).filter(([name, v]) => name.endsWith('Routes') && typeof v === 'function');
      expect(fns.length, `${file} exports a ...Routes function`).toBeGreaterThanOrEqual(1);
      for (const [name, fn] of fns) {
        expect((ROUTE_MODULES as readonly unknown[]).includes(fn), `${file}: ${name} is in ROUTE_MODULES`).toBe(true);
      }
    }
  });

  it('registers each module once', () => {
    expect(new Set(ROUTE_MODULES).size).toBe(ROUTE_MODULES.length);
  });
});
