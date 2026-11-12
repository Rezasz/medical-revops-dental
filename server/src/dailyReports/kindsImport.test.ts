import { describe, expect, it, vi } from 'vitest';

// FD-52's three kinds, each loaded before the kinds list: no static import cycle may make `kinds.ts` read one of them before it
// has run (a TDZ error in Node, `undefined` under vitest). A kind that imports the store, the engine, the live view or the
// list itself, or anything that reaches the workflow store, fails here on the kind that does. (importCycle.test.ts holds the
// same rule for the huddle and the engine's own modules.)
describe('the report kinds list, with FD-52 kinds loaded first', () => {
  for (const first of ['./treatmentList.js', './arAging.js', './weekly.js']) {
    it(`holds every kind when ${first} is imported first`, async () => {
      vi.resetModules();
      await import(/* @vite-ignore */ first);
      const { REPORT_KINDS } = await import('./kinds.js');
      expect(REPORT_KINDS.map((k) => k?.key)).toEqual(['morning_huddle', 'treatment_list', 'ar_aging', 'weekly_summary']);
      expect(REPORT_KINDS.every((k) => k !== undefined && typeof k.build === 'function')).toBe(true);
    });
  }
});
