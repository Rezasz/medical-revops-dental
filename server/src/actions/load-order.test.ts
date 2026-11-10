// pms.ts must be the first actions module this file loads: a cycle back into catalog.ts through it would leave the
// catalog half built, with no error. Keep its import first.
import './pms.js';
import { describe, expect, it } from 'vitest';
import { ACTIONS } from './catalog.js';

describe('actions load order', () => {
  it('the catalog is whole when pms.ts loads first', () => {
    const missing = Object.entries(ACTIONS)
      .filter(([, def]) => def === undefined)
      .map(([name]) => name);
    expect(missing).toEqual([]);
    expect(Object.keys(ACTIONS).length).toBe(16);
  });
});
