import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const DIR = dirname(fileURLToPath(import.meta.url));
// A table a function already counts: FD-64's calls, FD-70's reviews, FD-67's site, FD-73's ad leads, FD-44's runs.
const HAND_COUNT = /\b(?:FROM|JOIN)\s+["`]?(?:calls|reviews|review_platforms|site_daily|ad_leads|workflow_runs|workflow_run_steps)\b/i;
const GROUP_MODULES = ['frontdesk.ts', 'patients.ts', 'operations.ts', 'money.ts', 'growth.ts'];

describe('the KPI sources', () => {
  it('no hand count of a table a function counts', () => {
    // the pattern itself: it catches each table, in either keyword and case, and leaves our own tables alone
    for (const bad of ['SELECT COUNT(*) FROM calls WHERE x', 'select 1 from reviews', 'JOIN "ad_leads" l', 'x JOIN `site_daily`', 'FROM  workflow_run_steps s', 'from workflow_runs', 'FROM review_platforms']) {
      expect(HAND_COUNT.test(bad), bad).toBe(true);
    }
    for (const fine of ['FROM conversations c', 'FROM calls_x', 'FROM conversation_events', 'FROM crm_appointments', 'the calls table']) {
      expect(HAND_COUNT.test(fine), fine).toBe(false);
    }

    const files = readdirSync(DIR).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
    // a scan that reads nothing proves nothing: the frame and every group module that exists are in it
    expect(files).toEqual(expect.arrayContaining(['registry.ts', 'compute.ts', 'values.ts', 'routes.ts', 'frontdesk.ts', 'patients.ts']));
    for (const g of GROUP_MODULES) {
      if (readdirSync(DIR).includes(g)) expect(files, g).toContain(g);
    }
    for (const f of files) expect(HAND_COUNT.test(readFileSync(join(DIR, f), 'utf8')), `${f} counts a table by hand`).toBe(false);
  });
});
