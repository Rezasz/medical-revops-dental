import { createHash, timingSafeEqual } from 'node:crypto';
import type { Env } from '../env.js';

// Digests give timingSafeEqual equal-length inputs, so input length leaks nothing either.
const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest();

/** Admin sign-in check (spec §5). Both comparisons always run, so timing does not tell which one was wrong. */
export function adminCredentialsMatch(env: Pick<Env, 'ADMIN_USERNAME' | 'ADMIN_PASSWORD'>, username: string, password: string): boolean {
  const userOk = timingSafeEqual(sha256(username), sha256(env.ADMIN_USERNAME));
  const passOk = timingSafeEqual(sha256(password), sha256(env.ADMIN_PASSWORD));
  return userOk && passOk;
}
