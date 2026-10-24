import { describe, expect, it } from 'vitest';
import { testEnv } from '../../test/helpers.js';
import { adminCredentialsMatch } from './admin.js';

const env = testEnv({ ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'correct horse battery staple' });

describe('adminCredentialsMatch', () => {
  it('accepts only the exact username and password', () => {
    expect(adminCredentialsMatch(env, 'admin', 'correct horse battery staple')).toBe(true);
    expect(adminCredentialsMatch(env, 'admin', 'correct horse battery stapl')).toBe(false);
    expect(adminCredentialsMatch(env, 'admin', 'correct horse battery staple ')).toBe(false);
    expect(adminCredentialsMatch(env, 'Admin', 'correct horse battery staple')).toBe(false);
    expect(adminCredentialsMatch(env, 'root', 'correct horse battery staple')).toBe(false);
    expect(adminCredentialsMatch(env, '', '')).toBe(false);
    expect(adminCredentialsMatch(env, 'correct horse battery staple', 'admin')).toBe(false);
  });

  it('handles inputs of any length without throwing', () => {
    expect(adminCredentialsMatch(env, 'a'.repeat(10_000), 'b')).toBe(false);
    expect(adminCredentialsMatch(env, 'admin', 'ü€😀')).toBe(false);
  });
});
