import { describe, expect, it } from 'vitest';
import { daysBefore } from './MyCard';

describe('daysBefore', () => {
  it('steps back across month and year ends', () => {
    expect(daysBefore('2026-10-24', 29)).toBe('2026-09-25');
    expect(daysBefore('2026-03-01', 1)).toBe('2026-02-28');
    expect(daysBefore('2026-01-01', 1)).toBe('2025-12-31');
    expect(daysBefore('2026-10-24', 0)).toBe('2026-10-24');
  });
});
