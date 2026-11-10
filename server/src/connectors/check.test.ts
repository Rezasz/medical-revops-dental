import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { PMS_TOOLS } from '../integrations/contracts/pms.js';
import { checkContract, checkSummary } from './check.js';

const N = Object.keys(PMS_TOOLS).length;

/** The tools a faithful server lists: every contract tool with its input schema, as the mocks list them. */
function listed(): { name: string; inputSchema: unknown }[] {
  return Object.entries(PMS_TOOLS).map(([name, tool]) => ({ name, inputSchema: z.toJSONSchema(tool.input, { io: 'input' }) }));
}

describe('the contract check', () => {
  it('every contract tool present reads N of N', () => {
    // A server may offer more than the contract; extra tools do not count.
    const tools = [...listed(), { name: 'start_crawl', inputSchema: { type: 'object' } }];
    const check = checkContract('pms', tools);
    expect(check).toEqual({ available: N, total: N, missing: [], mismatched: [] });
    expect(checkSummary(check)).toBe(`${N} of ${N} actions available`);
    expect(N).toBeGreaterThan(10);
  });

  it('a missing tool is named', () => {
    const tools = listed().filter((t) => t.name !== 'list_waitlist' && t.name !== 'get_practice');
    const check = checkContract('pms', tools);
    expect(check).toEqual({ available: N - 2, total: N, missing: ['get_practice', 'list_waitlist'], mismatched: [] });
    expect(checkSummary(check)).toBe(`${N - 2} of ${N} actions available; missing: get_practice, list_waitlist`);
    // Nothing listed at all.
    expect(checkContract('pms', []).missing).toHaveLength(N);
    expect(checkSummary(checkContract('pms', []))).toMatch(new RegExp(`^0 of ${N} actions available; missing: `));
  });

  it('a tool without a required input property is mismatched', () => {
    const tools = listed().map((t) => {
      if (t.name === 'get_patient') return { name: t.name, inputSchema: { type: 'object', properties: { id: { type: 'string' } } } };
      // A schema that is not an object at all holds no property either.
      if (t.name === 'book_appointment') return { name: t.name, inputSchema: 'patient_id provider_id' };
      // A tool whose contract input has no required property matches whatever schema the server gives.
      if (t.name === 'get_practice') return { name: t.name, inputSchema: null };
      return t;
    });
    const check = checkContract('pms', tools.filter((t) => t.name !== 'list_waitlist'));
    expect(check).toEqual({ available: N - 3, total: N, missing: ['list_waitlist'], mismatched: ['get_patient', 'book_appointment'] });
    expect(checkSummary(check)).toBe(`${N - 3} of ${N} actions available; missing: list_waitlist; mismatched: get_patient, book_appointment`);
    // A property listed under another name of the prototype does not count.
    const proto = listed().map((t) => (t.name === 'get_patient' ? { name: t.name, inputSchema: { properties: Object.create({ patient_id: {} }) } } : t));
    expect(checkContract('pms', proto).mismatched).toEqual(['get_patient']);
  });
});
