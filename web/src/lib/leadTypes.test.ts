import type { LeadType } from '@contracts';
import { describe, expect, it } from 'vitest';
import { BUILT_IN_TYPES, choosable, typeLabel, typeTint, typeTone } from './leadTypes';

const LIST: LeadType[] = [
  ...BUILT_IN_TYPES,
  { category: 'commercial', label: 'Commercial', active: true, built_in: false },
  { category: 'holiday_homes', label: 'Holiday homes', active: false, built_in: false },
];

describe('lead types', () => {
  it('names a type from the list, its key when the list does not know it, and Unknown for none', () => {
    expect(typeLabel(LIST, 'commercial')).toBe('Commercial');
    expect(typeLabel(LIST, 'holiday_homes')).toBe('Holiday homes');
    expect(typeLabel(BUILT_IN_TYPES, 'commercial')).toBe('commercial');
    expect(typeLabel(LIST, null)).toBe('Unknown');
  });

  it('keeps the built-in colours and gives added types plum', () => {
    expect(['offplan', 'secondary', 'rental', 'commercial', null].map(typeTone)).toEqual(['gold', 'navy', 'teal', 'plum', 'muted']);
    expect(['offplan', 'commercial', null].map(typeTint)).toEqual(['offplan', 'other', 'none']);
  });

  it('offers active types, and a retired one only where it is already chosen', () => {
    expect(choosable(LIST).map((t) => t.category)).toEqual(['offplan', 'secondary', 'rental', 'commercial']);
    expect(choosable(LIST, ['holiday_homes']).map((t) => t.category)).toContain('holiday_homes');
  });
});
