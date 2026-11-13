import { describe, expect, it } from 'vitest';
import { createRandom, deriveSeed } from './random.js';

describe('createRandom', () => {
  it('repeats a sequence for a seed', () => {
    const a = createRandom(42);
    const b = createRandom(42);
    const seqA = Array.from({ length: 50 }, () => a.next());
    const seqB = Array.from({ length: 50 }, () => b.next());
    expect(seqA).toEqual(seqB);
    const c = createRandom(43);
    expect(Array.from({ length: 50 }, () => c.next())).not.toEqual(seqA);
  });

  it('next stays in [0, 1)', () => {
    const r = createRandom(7);
    for (let i = 0; i < 5000; i++) {
      const v = r.next();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('int is inclusive and in range', () => {
    const r = createRandom(1);
    const seen = new Set<number>();
    for (let i = 0; i < 2000; i++) {
      const v = r.int(3, 7);
      expect(Number.isInteger(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(3);
      expect(v).toBeLessThanOrEqual(7);
      seen.add(v);
    }
    expect([...seen].sort()).toEqual([3, 4, 5, 6, 7]);
    expect(r.int(5, 5)).toBe(5);
  });

  it('pick returns members and rejects an empty list', () => {
    const r = createRandom(9);
    const items = ['a', 'b', 'c'] as const;
    for (let i = 0; i < 50; i++) expect(items).toContain(r.pick(items));
    expect(() => r.pick([])).toThrow();
  });

  it('chance honours its extremes and is roughly proportional', () => {
    const r = createRandom(11);
    expect(Array.from({ length: 100 }, () => r.chance(0)).some(Boolean)).toBe(false);
    expect(Array.from({ length: 100 }, () => r.chance(1)).every(Boolean)).toBe(true);
    let hits = 0;
    for (let i = 0; i < 10_000; i++) if (r.chance(0.3)) hits++;
    expect(hits).toBeGreaterThan(2700);
    expect(hits).toBeLessThan(3300);
  });

  it('shuffle returns a permutation and leaves the input alone', () => {
    const r = createRandom(5);
    const input = Array.from({ length: 30 }, (_, i) => i);
    const copy = [...input];
    const out = r.shuffle(input);
    expect(input).toEqual(copy);
    expect([...out].sort((a, b) => a - b)).toEqual(copy);
    expect(out).not.toEqual(copy);
  });
});

describe('the moved generator', () => {
  // Taken from mocks/random.ts at dbd6dbc, before the move, so a change to the algorithm fails here.
  it('the moved generator draws as before', () => {
    expect(Array.from({ length: 6 }, ((r) => () => r.next())(createRandom(20261110)))).toEqual([
      0.47585524804890156, 0.4372278384398669, 0.7736968537792563, 0.2937412660103291, 0.3471537437289953,
      0.08541534398682415,
    ]);
    expect(Array.from({ length: 8 }, ((r) => () => r.int(1, 100))(createRandom(20261110)))).toEqual([
      48, 44, 78, 30, 35, 9, 17, 5,
    ]);
    expect(createRandom(20261110).shuffle([1, 2, 3, 4, 5, 6, 7, 8])).toEqual([7, 3, 1, 6, 2, 5, 8, 4]);
    expect(Array.from({ length: 6 }, ((r) => () => r.pick(['a', 'b', 'c', 'd']))(createRandom(20261110)))).toEqual([
      'b', 'b', 'd', 'b', 'b', 'a',
    ]);
    expect(Array.from({ length: 6 }, ((r) => () => r.chance(0.5))(createRandom(20261110)))).toEqual([
      true, true, false, true, true, true,
    ]);
    expect(Array.from({ length: 3 }, ((r) => () => r.next())(createRandom(0)))).toEqual([
      0.26642920868471265, 0.0003297457005828619, 0.2232720274478197,
    ]);
  });
});

describe('deriveSeed', () => {
  it('is deterministic and a 32-bit unsigned integer', () => {
    expect(deriveSeed(20261110, '2026-08-03', 'episodes')).toBe(deriveSeed(20261110, '2026-08-03', 'episodes'));
    for (const s of [deriveSeed(), deriveSeed(0), deriveSeed(-1, 'a'), deriveSeed(2 ** 40, '')]) {
      expect(Number.isInteger(s)).toBe(true);
      expect(s).toBeGreaterThanOrEqual(0);
      expect(s).toBeLessThan(2 ** 32);
    }
  });

  it('depends on the order of the parts', () => {
    expect(deriveSeed(1, 2)).not.toBe(deriveSeed(2, 1));
    expect(deriveSeed('a', 'b')).not.toBe(deriveSeed('b', 'a'));
  });

  it('gives distinct seeds for distinct parts, a number apart from the string that spells it', () => {
    const all = new Set<number>();
    const inputs: (number | string)[][] = [
      [],
      [0],
      ['0'],
      [12],
      ['12'],
      [1, 2],
      ['1', '2'],
      ['1,2'],
      ['12', ''],
      ['', '12'],
      ['a', 'bc'],
      ['ab', 'c'],
      [20261110, '2026-08-03', 'episodes'],
      [20261110, '2026-08-03', 'calls'],
      [20261110, '2026-08-04', 'episodes'],
      [20261111, '2026-08-03', 'episodes'],
    ];
    for (const parts of inputs) all.add(deriveSeed(...parts));
    expect(all.size).toBe(inputs.length);
  });

  it('spreads consecutive days over the whole range', () => {
    const seeds = Array.from({ length: 91 }, (_, i) => deriveSeed(20261110, `day-${i}`, 'episodes'));
    expect(new Set(seeds).size).toBe(91);
    // Not clustered: the high bit is set about half the time.
    const high = seeds.filter((s) => s >= 2 ** 31).length;
    expect(high).toBeGreaterThan(25);
    expect(high).toBeLessThan(66);
  });
});
