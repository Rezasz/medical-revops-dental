import { describe, expect, it } from 'vitest';
import { givenSecret, secretMatches } from './secret.js';

describe('secretMatches', () => {
  it('accepts the exact secret', () => {
    expect(secretMatches('bayut-secret', 'bayut-secret')).toBe(true);
  });

  it('rejects a wrong secret of the same length', () => {
    expect(secretMatches('bayut-secret', 'bayut-secreT')).toBe(false);
  });

  it('rejects secrets of a different length without throwing', () => {
    expect(secretMatches('bayut-secret', 'bayut')).toBe(false);
    expect(secretMatches('bayut-secret', 'bayut-secret-and-more')).toBe(false);
    expect(secretMatches('bayut-secret', 'bayut-secret ')).toBe(false);
  });

  it('rejects missing, empty and non-string values', () => {
    expect(secretMatches('bayut-secret', undefined)).toBe(false);
    expect(secretMatches('bayut-secret', null)).toBe(false);
    expect(secretMatches('bayut-secret', '')).toBe(false);
    expect(secretMatches('bayut-secret', ['bayut-secret'])).toBe(false);
    expect(secretMatches('bayut-secret', 42)).toBe(false);
  });

  it('never matches when the configured secret is empty', () => {
    expect(secretMatches('', '')).toBe(false);
    expect(secretMatches('', 'anything')).toBe(false);
  });

  it("rejects the other portal's secret", () => {
    expect(secretMatches('bayut-secret', 'pf-secret')).toBe(false);
    expect(secretMatches('pf-secret', 'bayut-secret')).toBe(false);
  });
});

describe('givenSecret', () => {
  it('prefers the header, falls back to the query token', () => {
    expect(givenSecret('from-header', 'from-query')).toBe('from-header');
    expect(givenSecret(undefined, 'from-query')).toBe('from-query');
    expect(givenSecret('', 'from-query')).toBe('from-query');
    expect(givenSecret(undefined, undefined)).toBeUndefined();
  });
});
