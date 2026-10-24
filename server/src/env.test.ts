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
  BITRIX_WEBHOOK_URL: 'https://x.bitrix24.com/rest/1/abc',
  BITRIX_QUALIFIED_STATUS_ID: 'IN_PROCESS',
  BAYUT_WEBHOOK_SECRET: 'b',
  PF_WEBHOOK_SECRET: 'p',
};

describe('parseEnv', () => {
  it('accepts a full environment with defaults', () => {
    const r = parseEnv(valid);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.env.AI_PAUSE_HOURS).toBe(12);
    expect(r.env.BITRIX_WEBHOOK_URL).toBe('https://x.bitrix24.com/rest/1/abc/');
    expect(r.env.MCP_SERVERS[0]?.name).toBe('props');
    expect(r.env.DEEPINFRA_API_KEY).toBeUndefined();
  });

  it('names each missing variable and never echoes values', () => {
    const { ADMIN_PASSWORD: _a, SESSION_SECRET: _s, ...rest } = valid;
    const r = parseEnv({ ...rest, PF_WEBHOOK_SECRET: '' });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.problems).toEqual(
      expect.arrayContaining(['ADMIN_PASSWORD is missing', 'SESSION_SECRET is missing', 'PF_WEBHOOK_SECRET is missing']),
    );
    expect(r.problems.join(' ')).not.toContain('sk-1');
  });

  it('requires the key of the chosen provider and E.164 numbers', () => {
    const r = parseEnv({ ...valid, LLM_PROVIDER: 'deepinfra', ADMIN_MOBILE: '0501234567' });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.problems.some((p) => p.startsWith('DEEPINFRA_API_KEY'))).toBe(true);
    expect(r.problems.some((p) => p.startsWith('ADMIN_MOBILE'))).toBe(true);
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
