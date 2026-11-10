import { describe, expect, it } from 'vitest';
import { PROVIDERS } from './providers.js';

describe('provider registry', () => {
  it('openai and deepinfra are LLM providers that take an api_key and no config', () => {
    for (const id of ['openai', 'deepinfra']) {
      const spec = PROVIDERS[id];
      expect(spec, id).toBeDefined();
      expect(spec?.kind).toBe('llm');
      expect(spec?.secrets).toEqual(['api_key']);
      expect(spec?.roles).toBeUndefined();
      expect(spec?.config.safeParse({}).success).toBe(true);
      // Config is strict: a key the provider does not declare (such as a secret) is refused.
      expect(spec?.config.safeParse({ api_key: 'x' }).success).toBe(false);
    }
  });

  it('every provider names its secrets and roles as plain keys', () => {
    const KEY = /^[a-z][a-z0-9_]{0,63}$/;
    for (const [id, spec] of Object.entries(PROVIDERS)) {
      expect(id, id).toMatch(KEY);
      expect(spec.label.trim(), id).not.toBe('');
      for (const name of spec.secrets) expect(name, id).toMatch(KEY);
      // Only connectors and channels hold a role.
      if (spec.kind === 'llm') expect(spec.roles, id).toBeUndefined();
      for (const role of spec.roles ?? []) expect(role, id).toMatch(KEY);
    }
  });

  it('every connector and channel provider declares a role, and no LLM provider does', () => {
    for (const [id, spec] of Object.entries(PROVIDERS)) {
      // A connector or channel with no role would be stored with role NULL, which the one-per-role index ignores.
      if (spec.kind === 'connector' || spec.kind === 'channel') expect(spec.roles?.length ?? 0, id).toBeGreaterThan(0);
      else expect(spec.roles ?? [], id).toEqual([]);
    }
  });
});
