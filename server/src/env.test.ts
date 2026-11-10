import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseEnv } from './env.js';

const valid = {
  ADMIN_USERNAME: 'admin',
  ADMIN_PASSWORD: 'pw',
  ADMIN_MOBILE: '+16025550123',
  WA_BUSINESS_NUMBER: '+16025550124',
  SESSION_SECRET: 'x'.repeat(40),
  SETTINGS_KEY: Buffer.alloc(32, 3).toString('base64'),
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
    expect(admin('(602) 555-0142')).toBe('+16025550142');
    expect(admin('009713669087')).toBe('+9713669087');
    expect(admin('abc')).toMatch(/^ADMIN_MOBILE/);
  });

  it('DATA_MODE defaults to fictional and rejects anything else', () => {
    const ok = parseEnv(valid);
    expect(ok.ok && ok.env.DATA_MODE).toBe('fictional');
    const explicit = parseEnv({ ...valid, DATA_MODE: 'fictional' });
    expect(explicit.ok && explicit.env.DATA_MODE).toBe('fictional');
    for (const v of ['live', 'real', 'Fictional', 'production']) {
      const r = parseEnv({ ...valid, DATA_MODE: v });
      expect(r.ok, v).toBe(false);
      if (!r.ok) expect(r.problems.some((p) => p.startsWith('DATA_MODE')), v).toBe(true);
    }
  });

  it('a blank DATA_MODE stops the boot, and .env.example ships a value that boots', () => {
    const blank = parseEnv({ ...valid, DATA_MODE: '' });
    expect(blank.ok).toBe(false);
    const example = readFileSync(fileURLToPath(new URL('../../.env.example', import.meta.url)), 'utf8');
    const line = example.split('\n').find((l) => l.startsWith('DATA_MODE='));
    expect(line, 'DATA_MODE is listed in .env.example').toBeDefined();
    const shipped = parseEnv({ ...valid, DATA_MODE: line!.slice('DATA_MODE='.length).trim() });
    expect(shipped.ok && shipped.env.DATA_MODE).toBe('fictional');
  });

  it('INSTALL_PROFILE defaults to none, takes atlantic, and rejects anything else', () => {
    const none = parseEnv(valid);
    expect(none.ok && none.env.INSTALL_PROFILE).toBe('none');
    const atlantic = parseEnv({ ...valid, INSTALL_PROFILE: 'atlantic' });
    expect(atlantic.ok && atlantic.env.INSTALL_PROFILE).toBe('atlantic');
    const bad = parseEnv({ ...valid, INSTALL_PROFILE: 'prima' });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.problems.some((p) => p.startsWith('INSTALL_PROFILE'))).toBe(true);
    const example = readFileSync(fileURLToPath(new URL('../../.env.example', import.meta.url)), 'utf8');
    expect(example.split('\n')).toContain('INSTALL_PROFILE=atlantic');
  });

  it('reads MCP_TOOLS as a comma-separated allowlist, blank meaning every tool', () => {
    const r = parseEnv({ ...valid, MCP_TOOLS: ' inventory__search_listings, inventory__get_listing ,' });
    expect(r.ok && r.env.MCP_TOOLS).toEqual(['inventory__search_listings', 'inventory__get_listing']);
    const blank = parseEnv({ ...valid, MCP_TOOLS: '' });
    expect(blank.ok && blank.env.MCP_TOOLS).toBeUndefined();
    expect(parseEnv({ ...valid, MCP_TOOLS: 'search_listings' }).ok).toBe(false);
  });

  it('SETTINGS_KEY is required and must decode to 32 bytes', () => {
    const { SETTINGS_KEY: _k, ...rest } = valid;
    const missing = parseEnv(rest);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.problems).toContain('SETTINGS_KEY is missing');
    const blank = parseEnv({ ...valid, SETTINGS_KEY: '' });
    expect(!blank.ok && blank.problems).toContain('SETTINGS_KEY is missing');
    for (const n of [31, 33, 16]) {
      const value = Buffer.alloc(n, 9).toString('base64');
      const r = parseEnv({ ...valid, SETTINGS_KEY: value });
      expect(r.ok, `${n} bytes`).toBe(false);
      if (r.ok) continue;
      // The problem names the variable and never echoes it.
      expect(r.problems.some((p) => p.startsWith('SETTINGS_KEY ')), `${n} bytes`).toBe(true);
      expect(r.problems.join(' ')).not.toContain(value);
    }
    const junk = parseEnv({ ...valid, SETTINGS_KEY: 'not-base64-at-all-but-long-enough-to-pass-a-length-check' });
    expect(junk.ok).toBe(false);
    if (!junk.ok) expect(junk.problems.join(' ')).not.toContain('not-base64');
    const ok = parseEnv(valid);
    expect(ok.ok && ok.env.SETTINGS_KEY).toBe(valid.SETTINGS_KEY);
    // .env.example lists it blank, with how to make one.
    const example = readFileSync(fileURLToPath(new URL('../../.env.example', import.meta.url)), 'utf8').split('\n');
    const at = example.indexOf('SETTINGS_KEY=');
    expect(at, 'SETTINGS_KEY= is listed blank').toBeGreaterThan(0);
    expect(example[at - 1]).toContain('openssl rand -base64 32');
  });

  it('rejects malformed MCP_SERVERS', () => {
    const r = parseEnv({ ...valid, MCP_SERVERS: 'not json' });
    expect(r.ok).toBe(false);
  });
});
