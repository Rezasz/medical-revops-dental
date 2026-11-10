import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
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
      const mod = (await import(`./${file.replace(/\.ts$/, '.js')}`)) as Record<string, unknown>;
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
