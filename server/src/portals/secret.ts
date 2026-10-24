import { createHash, timingSafeEqual } from 'node:crypto';

const digest = (value: string): Buffer => createHash('sha256').update(value).digest();

/**
 * Constant-time check of a webhook secret. Both sides are hashed first so the comparison always
 * sees equal-length buffers and the secret's length does not leak. Anything that is not a
 * non-empty string, or an empty configured secret, never matches.
 */
export function secretMatches(expected: string, given: unknown): boolean {
  if (typeof given !== 'string' || given === '' || expected === '') return false;
  return timingSafeEqual(digest(expected), digest(given));
}

/** The header wins; ?token= is the fallback for portals that cannot send headers. */
export function givenSecret(headerValue: unknown, queryToken: unknown): unknown {
  return headerValue !== undefined && headerValue !== '' ? headerValue : queryToken;
}
