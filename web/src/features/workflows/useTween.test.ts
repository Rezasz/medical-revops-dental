import { describe, expect, it } from 'vitest';
import { splitCount, tweenValue } from './useTween';

describe('count tween', () => {
  it('reads the leading number of a count and the words after it', () => {
    expect(splitCount('40 waiting')).toEqual({ n: 40, rest: ' waiting' });
    expect(splitCount('212')).toEqual({ n: 212, rest: '' });
    expect(splitCount('38%')).toEqual({ n: 38, rest: '%' });
    expect(splitCount('—')).toBeNull();
    expect(splitCount('No steps')).toBeNull();
  });

  it('glides from the old value to the new, easing out, and never past either', () => {
    expect(tweenValue(10, 50, 0)).toBe(10);
    expect(tweenValue(10, 50, 1)).toBe(50);
    expect(tweenValue(10, 50, 2)).toBe(50);
    expect(tweenValue(10, 50, -1)).toBe(10);
    const mid = tweenValue(10, 50, 0.5);
    expect(mid).toBeGreaterThan(30);
    expect(mid).toBeLessThan(50);
    expect(tweenValue(50, 10, 0.5)).toBeLessThan(30);
  });
});
