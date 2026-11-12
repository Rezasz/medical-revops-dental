import { describe, expect, it } from 'vitest';
import { cdtLabel } from './cdt.js';

describe('cdtLabel', () => {
  it('known codes read as code and word; unknown as the code', () => {
    expect(cdtLabel('D2740')).toBe('D2740 crown');
    expect(cdtLabel('D3330')).toBe('D3330 root canal');
    expect(cdtLabel('D1110')).toBe('D1110 cleaning');
    expect(cdtLabel('D5110')).toBe('D5110 denture');
    // A code the mocks never use reads as itself, and so does anything that is not a code.
    expect(cdtLabel('D9999')).toBe('D9999');
    expect(cdtLabel('not a code')).toBe('not a code');
    expect(cdtLabel('')).toBe('');
    // A prototype key is not a known code.
    expect(cdtLabel('constructor')).toBe('constructor');
  });
});
