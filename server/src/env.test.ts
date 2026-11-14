import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseEnv } from './env.js';

const valid = {
  ADMIN_USERNAME: 'admin',
  ADMIN_PASSWORD: 'pw',
  WA_BUSINESS_NUMBER: '+16025550124',
  SESSION_SECRET: 'x'.repeat(40),
  SETTINGS_KEY: Buffer.alloc(32, 3).toString('base64'),
  PUBLIC_URL: 'https://prima.qualibot.pro',
  DATA_DIR: '/data',
  OPENAI_API_KEY: 'invented-openai-key-1',
  DEEPINFRA_API_KEY: '',
  LLM_PROVIDER: 'openai',
  LLM_MODEL: 'gpt-4.1-mini',
};

/** The four mock channel secrets, stand-ins made at run time (not credentials). */
function channelSecrets(): Record<'MOCK_SMS_API_KEY' | 'MOCK_SMS_WEBHOOK_SECRET' | 'MOCK_EMAIL_API_KEY' | 'MOCK_EMAIL_WEBHOOK_SECRET', string> {
  const make = (): string => randomBytes(24).toString('hex');
  return { MOCK_SMS_API_KEY: make(), MOCK_SMS_WEBHOOK_SECRET: make(), MOCK_EMAIL_API_KEY: make(), MOCK_EMAIL_WEBHOOK_SECRET: make() };
}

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

  it('accepts a full environment with defaults', () => {
    const r = parseEnv(valid);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.env.AI_PAUSE_HOURS).toBe(12);
    expect(r.env.SEED_CONNECTORS).toBe('none');
    expect(r.env.CONNECTOR_HOST_ALLOWLIST).toEqual([]);
    expect(r.env.DEEPINFRA_API_KEY).toBeUndefined();
  });

  it('names each missing variable and never echoes values', () => {
    const { ADMIN_PASSWORD: _a, SESSION_SECRET: _s, ...rest } = valid;
    const r = parseEnv({ ...rest, DATA_DIR: '' });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.problems).toEqual(
      expect.arrayContaining(['ADMIN_PASSWORD is missing', 'SESSION_SECRET is missing', 'DATA_DIR is missing']),
    );
    expect(r.problems.join(' ')).not.toContain('invented-openai-key-1');
  });

  it('requires an E.164 business number, and none of the four LLM variables (FD-83: they seed the store once)', () => {
    const r = parseEnv({ ...valid, LLM_PROVIDER: 'deepinfra', WA_BUSINESS_NUMBER: '0501234567' });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.problems).toEqual(['WA_BUSINESS_NUMBER must be E.164, e.g. +16025550123']);
    // Absent or blank, each of the four is unset, and the app boots.
    const { OPENAI_API_KEY: _o, DEEPINFRA_API_KEY: _d, LLM_PROVIDER: _p, LLM_MODEL: _m, ...bare } = valid;
    for (const source of [bare, { ...bare, OPENAI_API_KEY: '', DEEPINFRA_API_KEY: ' ', LLM_PROVIDER: '', LLM_MODEL: '' }]) {
      const none = parseEnv(source);
      expect(none.ok ? [none.env.OPENAI_API_KEY, none.env.DEEPINFRA_API_KEY, none.env.LLM_PROVIDER, none.env.LLM_MODEL] : none.problems).toEqual([
        undefined,
        undefined,
        undefined,
        undefined,
      ]);
    }
    // Set, the provider is still one of the two.
    const other = parseEnv({ ...valid, LLM_PROVIDER: 'anthropic' });
    expect(!other.ok && other.problems.some((p) => p.startsWith('LLM_PROVIDER'))).toBe(true);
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

  it('a blank DATA_MODE means fictional, and .env.example ships a value that boots', () => {
    const blank = parseEnv({ ...valid, DATA_MODE: '' });
    expect(blank.ok ? blank.env.DATA_MODE : blank.problems.join('; ')).toBe('fictional');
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

  it('DEMO_HISTORY is on by default, takes on or off, and a blank means on', () => {
    const unset = parseEnv(valid);
    expect(unset.ok && unset.env.DEMO_HISTORY).toBe('on');
    const blank = parseEnv({ ...valid, DEMO_HISTORY: '' });
    expect(blank.ok && blank.env.DEMO_HISTORY).toBe('on');
    const off = parseEnv({ ...valid, DEMO_HISTORY: 'off' });
    expect(off.ok && off.env.DEMO_HISTORY).toBe('off');
    for (const v of ['yes', 'true', 'ON', '1']) {
      const bad = parseEnv({ ...valid, DEMO_HISTORY: v });
      expect(bad.ok, v).toBe(false);
      if (!bad.ok) expect(bad.problems.some((p) => p.startsWith('DEMO_HISTORY')), v).toBe(true);
    }
  });

  it('DEMO_HISTORY_SEED defaults to 20261110, takes a whole number up to 32 bits, and a blank means the default', () => {
    const seedOf = (extra: Record<string, string>): number | string => {
      const r = parseEnv({ ...valid, ...extra });
      return r.ok ? r.env.DEMO_HISTORY_SEED : r.problems.join('; ');
    };
    expect(seedOf({})).toBe(20261110);
    expect(seedOf({ DEMO_HISTORY_SEED: '' })).toBe(20261110);
    expect(seedOf({ DEMO_HISTORY_SEED: '42' })).toBe(42);
    expect(seedOf({ DEMO_HISTORY_SEED: '0' })).toBe(0);
    expect(seedOf({ DEMO_HISTORY_SEED: '4294967295' })).toBe(4294967295);
    for (const v of ['-1', '4294967296', '1.5', 'abc']) {
      const bad = parseEnv({ ...valid, DEMO_HISTORY_SEED: v });
      expect(bad.ok, v).toBe(false);
      if (!bad.ok) expect(bad.problems.some((p) => p.startsWith('DEMO_HISTORY_SEED')), v).toBe(true);
    }
  });

  it('.env.example lists DEMO_HISTORY and DEMO_HISTORY_SEED blank, and the blank lines boot', () => {
    const example = readFileSync(fileURLToPath(new URL('../../.env.example', import.meta.url)), 'utf8').split('\n');
    expect(example).toContain('DEMO_HISTORY=');
    expect(example).toContain('DEMO_HISTORY_SEED=');
    const r = parseEnv({ ...valid, DEMO_HISTORY: '', DEMO_HISTORY_SEED: '' });
    expect(r.ok && [r.env.DEMO_HISTORY, r.env.DEMO_HISTORY_SEED]).toEqual(['on', 20261110]);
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

  it('SEED_CONNECTORS=mocks needs MOCKS_URL and MOCK_DENTRIX_TOKEN', () => {
    // A stand-in, built at run time; not a credential.
    const token = ['standin', 'dentrix', 'token', 'x'.repeat(16)].join('-');
    const missing = parseEnv({ ...valid, SEED_CONNECTORS: 'mocks' });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.problems).toEqual(expect.arrayContaining(['MOCKS_URL is missing', 'MOCK_DENTRIX_TOKEN is missing']));
    const badUrl = parseEnv({ ...valid, SEED_CONNECTORS: 'mocks', MOCKS_URL: 'ftp://mocks.example.com', MOCK_DENTRIX_TOKEN: token });
    expect(badUrl.ok).toBe(false);
    if (!badUrl.ok) expect(badUrl.problems.join(' ')).not.toContain(token);
    const ok = parseEnv({ ...valid, SEED_CONNECTORS: 'mocks', MOCKS_URL: 'http://localhost:4100', MOCK_DENTRIX_TOKEN: token, ...channelSecrets() });
    expect(ok.ok && ok.env.SEED_CONNECTORS).toBe('mocks');
    expect(ok.ok && ok.env.MOCKS_URL).toBe('http://localhost:4100');
    // Without mocks, neither is needed; anything else is refused.
    expect(parseEnv({ ...valid, SEED_CONNECTORS: 'none' }).ok).toBe(true);
    expect(parseEnv({ ...valid, SEED_CONNECTORS: 'dentrix' }).ok).toBe(false);
    // The allowlist is host:port entries, lower-cased.
    const allow = parseEnv({ ...valid, CONNECTOR_HOST_ALLOWLIST: ' Mocks.Internal:4100, 10.0.0.5:443 ,[::1]:4100,' });
    expect(allow.ok && allow.env.CONNECTOR_HOST_ALLOWLIST).toEqual(['mocks.internal:4100', '10.0.0.5:443', '[::1]:4100']);
    for (const bad of ['mocks.internal', 'http://mocks.internal:4100', 'a b:80']) {
      expect(parseEnv({ ...valid, CONNECTOR_HOST_ALLOWLIST: bad }).ok, bad).toBe(false);
    }
    // .env.example ships every new variable blank.
    const example = readFileSync(fileURLToPath(new URL('../../.env.example', import.meta.url)), 'utf8').split('\n');
    for (const name of ['CONNECTOR_HOST_ALLOWLIST', 'SEED_CONNECTORS', 'MOCKS_URL', 'MOCK_DENTRIX_TOKEN']) expect(example, name).toContain(`${name}=`);
  });

  it('SEED_CONNECTORS=mocks needs the four mock channel secrets, each at least 32 characters; blank is unset', () => {
    const base = { ...valid, SEED_CONNECTORS: 'mocks', MOCKS_URL: 'http://localhost:4100', MOCK_DENTRIX_TOKEN: 'standin-dentrix-token-'.padEnd(40, 'x') };
    const secrets = channelSecrets();
    const names = Object.keys(secrets);
    expect(names).toEqual(['MOCK_SMS_API_KEY', 'MOCK_SMS_WEBHOOK_SECRET', 'MOCK_EMAIL_API_KEY', 'MOCK_EMAIL_WEBHOOK_SECRET']);
    const ok = parseEnv({ ...base, ...secrets });
    expect(ok.ok ? 'boots' : ok.problems.join('; ')).toBe('boots');
    if (ok.ok) expect(ok.env.MOCK_SMS_API_KEY).toBe(secrets.MOCK_SMS_API_KEY);
    for (const name of names) {
      for (const blank of [undefined, '', '   ']) {
        const r = parseEnv({ ...base, ...secrets, [name]: blank });
        expect(r.ok ? 'boots' : r.problems, `${name}=${JSON.stringify(blank)}`).toEqual([`${name} is missing`]);
      }
      // Too short is named, and the value is not.
      const short = 's'.repeat(31);
      const r = parseEnv({ ...base, ...secrets, [name]: short });
      expect(r.ok ? 'boots' : r.problems, name).toEqual([`${name} must be at least 32 characters`]);
    }
    // Without mocks none is needed, and a blank one is unset.
    const none = parseEnv({ ...valid, MOCK_SMS_API_KEY: '', MOCK_EMAIL_WEBHOOK_SECRET: ' ' });
    expect(none.ok && [none.env.MOCK_SMS_API_KEY, none.env.MOCK_EMAIL_WEBHOOK_SECRET]).toEqual([undefined, undefined]);
  });

  it('the mock voice channel secrets are optional, never needed by SEED_CONNECTORS=mocks, and at least 32 characters', () => {
    // FD-64: a stack whose mocks have no voice module boots without them, and the voice channel is then not seeded.
    const base = { ...valid, SEED_CONNECTORS: 'mocks', MOCKS_URL: 'http://localhost:4100', MOCK_DENTRIX_TOKEN: 'standin-dentrix-token-'.padEnd(40, 'x'), ...channelSecrets() };
    const without = parseEnv(base);
    expect(without.ok ? 'boots' : without.problems.join('; ')).toBe('boots');
    if (without.ok) expect([without.env.MOCK_VOICE_API_KEY, without.env.MOCK_VOICE_WEBHOOK_SECRET]).toEqual([undefined, undefined]);
    const make = (): string => randomBytes(24).toString('hex');
    const voice = { MOCK_VOICE_API_KEY: make(), MOCK_VOICE_WEBHOOK_SECRET: make() };
    const withVoice = parseEnv({ ...base, ...voice });
    expect(withVoice.ok && [withVoice.env.MOCK_VOICE_API_KEY, withVoice.env.MOCK_VOICE_WEBHOOK_SECRET]).toEqual([voice.MOCK_VOICE_API_KEY, voice.MOCK_VOICE_WEBHOOK_SECRET]);
    const short = parseEnv({ ...base, MOCK_VOICE_API_KEY: 's'.repeat(31) });
    expect(short.ok ? 'boots' : short.problems).toEqual(['MOCK_VOICE_API_KEY must be at least 32 characters']);
    const blank = parseEnv({ ...base, MOCK_VOICE_WEBHOOK_SECRET: ' ' });
    expect(blank.ok && blank.env.MOCK_VOICE_WEBHOOK_SECRET).toBeUndefined();
  });

  it('MOCKS_ADMIN_TOKEN is optional and at least 32 characters', () => {
    const token = randomBytes(24).toString('hex'); // a stand-in made at run time, 48 characters
    // Unset, blank or blanks: Play the night is blocked as no_mocks, and the app boots.
    for (const unset of [undefined, '', '   ']) {
      const r = parseEnv({ ...valid, MOCKS_ADMIN_TOKEN: unset });
      expect(r.ok ? r.env.MOCKS_ADMIN_TOKEN : r.problems, `MOCKS_ADMIN_TOKEN=${JSON.stringify(unset)}`).toBeUndefined();
    }
    const set = parseEnv({ ...valid, MOCKS_ADMIN_TOKEN: token });
    expect(set.ok && set.env.MOCKS_ADMIN_TOKEN).toBe(token);
    const edge = parseEnv({ ...valid, MOCKS_ADMIN_TOKEN: 'a'.repeat(32) });
    expect(edge.ok ? 'boots' : edge.problems).toBe('boots');
    // Too short is named, and the value is not.
    const short = parseEnv({ ...valid, MOCKS_ADMIN_TOKEN: 's'.repeat(31) });
    expect(short.ok ? 'boots' : short.problems).toEqual(['MOCKS_ADMIN_TOKEN must be at least 32 characters']);
    // It is the mocks' own token: setting it never makes SEED_CONNECTORS=mocks need it.
    const seeded = parseEnv({ ...valid, SEED_CONNECTORS: 'mocks', MOCKS_URL: 'http://127.0.0.1:4100', MOCK_DENTRIX_TOKEN: 'd'.repeat(40), ...channelSecrets() });
    expect(seeded.ok ? 'boots' : seeded.problems).toBe('boots');
  });

  it('a blank value takes the default, and the values .env.example ships boot', () => {
    // KEY= copied from the template reaches the app as an empty string (compose's env_file, Dokploy).
    const defaults = { PORT: 3000, SEED_CONNECTORS: 'none', DATA_MODE: 'fictional', AI_PAUSE_HOURS: 12, INSTALL_PROFILE: 'none' } as const;
    for (const [name, value] of Object.entries(defaults)) {
      for (const blank of ['', '  ']) {
        const r = parseEnv({ ...valid, [name]: blank });
        expect.soft(r.ok ? r.env[name as keyof typeof defaults] : r.problems.join('; '), `${name}=${JSON.stringify(blank)}`).toBe(value);
      }
    }
    // A variable with no default is still missing when blank. NODE_ENV stays refused blank: a blank one would turn off
    // secure cookies, and both compose files set it.
    const noDir = parseEnv({ ...valid, DATA_DIR: '' });
    expect(!noDir.ok && noDir.problems).toContain('DATA_DIR is missing');
    const noMode = parseEnv({ ...valid, NODE_ENV: '' });
    expect(!noMode.ok && noMode.problems).toContain('NODE_ENV is missing');

    // Every line .env.example ships, with only what an operator must fill filled in, and NODE_ENV as compose sets it.
    const example = readFileSync(fileURLToPath(new URL('../../.env.example', import.meta.url)), 'utf8');
    const shipped = Object.fromEntries(example.split('\n').flatMap((line) => {
      const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
      return m ? [[m[1]!, m[2]!]] : [];
    }));
    expect(shipped.SEED_CONNECTORS, 'SEED_CONNECTORS ships blank').toBe('');
    const booted = parseEnv({ ...shipped, ...valid, NODE_ENV: 'production' });
    expect(booted.ok ? 'boots' : booted.problems.join('; ')).toBe('boots');
    if (!booted.ok) return;
    const { PORT, SEED_CONNECTORS, CONNECTOR_HOST_ALLOWLIST, MOCKS_URL, DATA_MODE, AI_PAUSE_HOURS, INSTALL_PROFILE } = booted.env;
    expect({ PORT, SEED_CONNECTORS, CONNECTOR_HOST_ALLOWLIST, MOCKS_URL, DATA_MODE, AI_PAUSE_HOURS, INSTALL_PROFILE }).toEqual({
      PORT: 3000,
      SEED_CONNECTORS: 'none',
      CONNECTOR_HOST_ALLOWLIST: [],
      MOCKS_URL: undefined,
      DATA_MODE: 'fictional',
      AI_PAUSE_HOURS: 12,
      INSTALL_PROFILE: 'atlantic',
    });
  });

  it('HOST defaults to 0.0.0.0 and takes an address', () => {
    for (const unset of [undefined, '', '  ']) {
      const r = parseEnv({ ...valid, HOST: unset });
      expect(r.ok ? r.env.HOST : r.problems.join('; '), `HOST=${JSON.stringify(unset)}`).toBe('0.0.0.0');
    }
    for (const address of ['127.0.0.1', '::1']) {
      const r = parseEnv({ ...valid, HOST: address });
      expect(r.ok ? r.env.HOST : r.problems.join('; '), address).toBe(address);
    }
    // A name is refused, so a rig that wants loopback writes 127.0.0.1; the problem names HOST, never the value.
    for (const refused of ['localhost', 'not an address']) {
      const r = parseEnv({ ...valid, HOST: refused });
      expect(r.ok, refused).toBe(false);
      if (r.ok) continue;
      expect(r.problems, refused).toEqual(['HOST must be an IPv4 or IPv6 address']);
      expect(r.problems.join(' '), refused).not.toContain(refused);
    }
  });

  it("SITE_HOST is a host name only, never PUBLIC_URL's host; blank means site. + that host (FD-67)", () => {
    for (const unset of [undefined, '', '  ']) {
      const r = parseEnv({ ...valid, SITE_HOST: unset });
      expect(r.ok ? r.env.SITE_HOST : r.problems.join('; '), `SITE_HOST=${JSON.stringify(unset)}`).toBeUndefined();
    }
    for (const host of ['site.qualibot.pro', 'localhost', 'www.atlantic-dental.example.com', 'a1.b2']) {
      const r = parseEnv({ ...valid, SITE_HOST: host });
      expect(r.ok ? r.env.SITE_HOST : r.problems.join('; '), host).toBe(host);
    }
    // A scheme, a port, a path, a user, a space, an upper-case letter or a stray dot: each refused, by name only.
    for (const refused of ['https://site.qualibot.pro', 'site.qualibot.pro:8443', 'site.qualibot.pro/x', 'me@site.qualibot.pro', 'site qualibot.pro', 'Site.Qualibot.pro', '.site.qualibot.pro', 'site..qualibot.pro', 'site.qualibot.pro.', '-site.qualibot.pro', 'site_1.qualibot.pro', '[::1]', `${'a'.repeat(64)}.example.com`]) {
      const r = parseEnv({ ...valid, SITE_HOST: refused });
      expect(r.ok, refused).toBe(false);
      if (r.ok) continue;
      expect(r.problems, refused).toEqual(['SITE_HOST must be a host name only: lowercase letters, digits, dots and hyphens']);
      expect(r.problems.join(' '), refused).not.toContain(refused);
    }
    // The app's own host would put the site and the staff app on one origin: refused, whatever PUBLIC_URL's case or port.
    for (const [publicUrl, siteHost] of [
      ['https://prima.qualibot.pro', 'prima.qualibot.pro'],
      ['https://Prima.Qualibot.pro:8443/app', 'prima.qualibot.pro'],
      ['http://127.0.0.1:3967', '127.0.0.1'],
    ] as const) {
      const r = parseEnv({ ...valid, PUBLIC_URL: publicUrl, SITE_HOST: siteHost });
      expect(r.ok, siteHost).toBe(false);
      if (!r.ok) expect(r.problems, siteHost).toEqual(["SITE_HOST must differ from PUBLIC_URL's host"]);
    }
  });

  it('SIMULATOR_URL takes http(s) only, SUPPORT_EMAIL an email, and blank is unset', () => {
    const ok = parseEnv({ ...valid, SIMULATOR_URL: 'http://localhost:4100/sim', SUPPORT_EMAIL: 'support@example.com' });
    expect(ok.ok && [ok.env.SIMULATOR_URL, ok.env.SUPPORT_EMAIL]).toEqual(['http://localhost:4100/sim', 'support@example.com']);
    expect(parseEnv({ ...valid, SIMULATOR_URL: 'https://sim.example.com/sim' }).ok).toBe(true);
    for (const blank of [undefined, '', '   ']) {
      const r = parseEnv({ ...valid, SIMULATOR_URL: blank, SUPPORT_EMAIL: blank });
      expect(r.ok && [r.env.SIMULATOR_URL, r.env.SUPPORT_EMAIL], JSON.stringify(blank)).toEqual([undefined, undefined]);
    }
    for (const bad of ['ftp://sim.example.com', 'javascript:alert(1)', 'localhost:4100/sim', 'not a url']) {
      const r = parseEnv({ ...valid, SIMULATOR_URL: bad });
      expect(r.ok, bad).toBe(false);
      if (!r.ok) {
        expect(r.problems.some((p) => p.startsWith('SIMULATOR_URL')), bad).toBe(true);
        expect(r.problems.join(' '), bad).not.toContain(bad);
      }
    }
    for (const bad of ['support', 'support@', 'a b@example.com', 'mailto:support@example.com']) {
      const r = parseEnv({ ...valid, SUPPORT_EMAIL: bad });
      expect(r.ok, bad).toBe(false);
      if (!r.ok) expect(r.problems.some((p) => p.startsWith('SUPPORT_EMAIL')), bad).toBe(true);
    }
    // .env.example ships both blank, so a copied file boots with the buttons off.
    const example = readFileSync(fileURLToPath(new URL('../../.env.example', import.meta.url)), 'utf8').split('\n');
    expect(example).toContain('SIMULATOR_URL=');
    expect(example).toContain('SUPPORT_EMAIL=');
  });

  it('MCP_SERVERS is no longer read', () => {
    const r = parseEnv({ ...valid, MCP_SERVERS: 'not json', MCP_TOOLS: 'search_listings' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.env).not.toHaveProperty('MCP_SERVERS');
    expect(r.env).not.toHaveProperty('MCP_TOOLS');
    const example = readFileSync(fileURLToPath(new URL('../../.env.example', import.meta.url)), 'utf8');
    expect(example).not.toMatch(/^MCP_(SERVERS|TOOLS)=/m);
  });
});
