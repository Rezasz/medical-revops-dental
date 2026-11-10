import { describe, expect, it } from 'vitest';
import { parseEnv } from './env.js';

const valid = {
  ADMIN_USERNAME: 'admin',
  ADMIN_PASSWORD: 'pw',
  ADMIN_MOBILE: '+971501234567',
  WA_BUSINESS_NUMBER: '+971507654321',
  SESSION_SECRET: 'x'.repeat(40),
  PUBLIC_URL: 'https://prima.qualibot.pro',
  DATA_DIR: '/data',
  OPENAI_API_KEY: 'sk-1',
  DEEPINFRA_API_KEY: '',
  LLM_PROVIDER: 'openai',
  LLM_MODEL: 'gpt-4.1-mini',
  MCP_SERVERS: '[{"name":"props","url":"https://mcp.example.com/mcp","headers":{"Authorization":"Bearer t"}}]',
};

describe('parseEnv', () => {
  it('drops the Bitrix, Bayut and Property Finder variables', () => {
    const r = parseEnv({
      ...valid,
      BITRIX_WEBHOOK_URL: 'https://x.example.com/rest/1/abc',
      BITRIX_QUALIFIED_STATUS_ID: 'IN_PROCESS',
      BAYUT_WEBHOOK_SECRET: 'b',
      PF_WEBHOOK_SECRET: 'p',
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    for (const key of ['BITRIX_WEBHOOK_URL', 'BITRIX_QUALIFIED_STATUS_ID', 'BAYUT_WEBHOOK_SECRET', 'PF_WEBHOOK_SECRET']) {
      expect(r.env, key).not.toHaveProperty(key);
    }
  });

  it('MCP_SERVERS defaults to an empty list', () => {
    const { MCP_SERVERS: _m, ...rest } = valid;
    const r = parseEnv(rest);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.env.MCP_SERVERS).toEqual([]);
  });

  it('accepts a full environment with defaults', () => {
    const r = parseEnv(valid);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.env.AI_PAUSE_HOURS).toBe(12);
    expect(r.env.MCP_SERVERS[0]?.name).toBe('props');
    expect(r.env.DEEPINFRA_API_KEY).toBeUndefined();
  });

  it('names each missing variable and never echoes values', () => {
    const { ADMIN_PASSWORD: _a, SESSION_SECRET: _s, ...rest } = valid;
    const r = parseEnv({ ...rest, LLM_MODEL: '' });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.problems).toEqual(
      expect.arrayContaining(['ADMIN_PASSWORD is missing', 'SESSION_SECRET is missing', 'LLM_MODEL is missing']),
    );
    expect(r.problems.join(' ')).not.toContain('sk-1');
  });

  it('requires the key of the chosen provider and an E.164 business number', () => {
    const r = parseEnv({ ...valid, LLM_PROVIDER: 'deepinfra', WA_BUSINESS_NUMBER: '0501234567' });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.problems.some((p) => p.startsWith('DEEPINFRA_API_KEY'))).toBe(true);
    expect(r.problems.some((p) => p.startsWith('WA_BUSINESS_NUMBER'))).toBe(true);
  });

  it('takes any phone number for ADMIN_MOBILE, written any way, as + and digits', () => {
    const admin = (v: string) => {
      const r = parseEnv({ ...valid, ADMIN_MOBILE: v });
      return r.ok ? r.env.ADMIN_MOBILE : r.problems.join('; ');
    };
    expect(admin('00971523669087')).toBe('+971523669087');
    expect(admin('050 123 4567')).toBe('+971501234567');
    expect(admin('009713669087')).toBe('+9713669087');
    expect(admin('abc')).toMatch(/^ADMIN_MOBILE/);
  });

  it('reads MCP_TOOLS as a comma-separated allowlist, blank meaning every tool', () => {
    const r = parseEnv({ ...valid, MCP_TOOLS: ' inventory__search_listings, inventory__get_listing ,' });
    expect(r.ok && r.env.MCP_TOOLS).toEqual(['inventory__search_listings', 'inventory__get_listing']);
    const blank = parseEnv({ ...valid, MCP_TOOLS: '' });
    expect(blank.ok && blank.env.MCP_TOOLS).toBeUndefined();
    expect(parseEnv({ ...valid, MCP_TOOLS: 'search_listings' }).ok).toBe(false);
  });

  it('rejects malformed MCP_SERVERS', () => {
    const r = parseEnv({ ...valid, MCP_SERVERS: 'not json' });
    expect(r.ok).toBe(false);
  });
});
