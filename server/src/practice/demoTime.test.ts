import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tmpDb, type TmpDb } from '../../test/helpers.js';
import { demoOffsetMs, setClockForTests, setDemoOffsetMs } from '../lib/clock.js';
import { loadDemoOffset, saveDemoOffset } from './demoTime.js';

const DAY = 86_400_000;
let t: TmpDb;
beforeEach(() => {
  t = tmpDb();
});
afterEach(() => {
  setClockForTests(null);
  setDemoOffsetMs(0);
  t.cleanup();
});

describe('demo time', () => {
  it('a saved offset applies at the next boot', () => {
    saveDemoOffset(t.db, 3 * DAY);
    expect(demoOffsetMs()).toBe(3 * DAY);
    setClockForTests(null); // a fresh process starts at zero
    setDemoOffsetMs(0);
    expect(demoOffsetMs()).toBe(0);
    loadDemoOffset(t.db);
    expect(demoOffsetMs()).toBe(3 * DAY);
  });

  it('loads zero when nothing is saved', () => {
    setDemoOffsetMs(5 * DAY);
    loadDemoOffset(t.db);
    expect(demoOffsetMs()).toBe(0);
  });

  it('rejects an offset over 30 days, changing nothing', () => {
    saveDemoOffset(t.db, DAY);
    expect(() => saveDemoOffset(t.db, 30 * DAY + 1)).toThrow();
    expect(() => saveDemoOffset(t.db, -30 * DAY - 1)).toThrow();
    expect(() => saveDemoOffset(t.db, Number.NaN)).toThrow();
    expect(demoOffsetMs()).toBe(DAY);
    setDemoOffsetMs(0);
    loadDemoOffset(t.db);
    expect(demoOffsetMs()).toBe(DAY);
  });

  it('accepts exactly 30 days either way', () => {
    saveDemoOffset(t.db, 30 * DAY);
    expect(demoOffsetMs()).toBe(30 * DAY);
    saveDemoOffset(t.db, -30 * DAY);
    expect(demoOffsetMs()).toBe(-30 * DAY);
  });
});
