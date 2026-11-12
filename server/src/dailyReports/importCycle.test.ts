import { describe, expect, it, vi } from 'vitest';

// A report kind module loaded before the kinds list must still find its own export there: no static import cycle may make
// `kinds.ts` read `huddleReport` before `huddle.ts` has run (a TDZ error in Node, `undefined` under vitest).
describe('the report kinds list', () => {
  it('holds every kind whichever module is imported first', async () => {
    for (const first of ['./huddle.js', './live.js', './store.js', './engine.js']) {
      vi.resetModules();
      await import(/* @vite-ignore */ first);
      const { REPORT_KINDS } = await import('./kinds.js');
      expect(REPORT_KINDS.length, first).toBeGreaterThan(0);
      expect(REPORT_KINDS.every((k) => k !== undefined && typeof k.build === 'function'), first).toBe(true);
    }
  });
});
