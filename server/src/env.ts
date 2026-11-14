import { isIP } from 'node:net';
import { z } from 'zod';
import { parseSettingsKey } from './integrations/crypto.js';
import { normalisePhone } from './lib/phone.js';

const required = z.string().trim().min(1, 'is required');
const e164 = required.refine((v) => normalisePhone(v) === v, 'must be E.164, e.g. +16025550123');
// The message names the rule only; parseEnv prefixes the variable's name and never its value.
const settingsKey = required.refine((v) => {
  try {
    parseSettingsKey(v);
    return true;
  } catch {
    return false;
  }
}, 'must be base64 of exactly 32 bytes (openssl rand -base64 32)');
// A line copied blank from .env.example (KEY=) means unset, so the variable takes its default (or is missing).
const blankIsUnset = <T extends z.ZodType>(schema: T) =>
  z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), schema);
const optional = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? v : undefined));

// host:port, the host a name, an IPv4 address or a bracketed IPv6 address; compared case-insensitively.
const HOST_PORT = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+):\d{1,5}$/;
// A shared secret with the mocks: blank is unset; set, it must be long enough not to be guessed.
const mockSecret = blankIsUnset(z.string().min(32, 'must be at least 32 characters').optional());
// The address to listen on: an IPv4 or IPv6 literal; blank is 0.0.0.0. A name such as localhost is refused, since it
// can resolve to either family.
const bindHost = blankIsUnset(z.string().trim().refine((v) => isIP(v) !== 0, 'must be an IPv4 or IPv6 address').default('0.0.0.0'));
// zod runs the refinement even when z.url() refused the text, and `new URL` throws on it: a bad value must be a problem, not a crash.
const httpUrl = z.url().refine((v) => URL.canParse(v) && /^https?:$/.test(new URL(v).protocol), 'must be an http or https URL');
// FD-67: the public website's host name only, each label 1–63 lowercase letters, digits or inner hyphens; no scheme,
// port, path, user or space. Compared with PUBLIC_URL's host in superRefine.
const HOST_NAME = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const siteHost = blankIsUnset(z.string().regex(HOST_NAME, 'must be a host name only: lowercase letters, digits, dots and hyphens').optional());

/** The env values the mock channels are seeded from (channels/seed.ts). */
export const MOCK_CHANNEL_SECRETS = ['MOCK_SMS_API_KEY', 'MOCK_SMS_WEBHOOK_SECRET', 'MOCK_EMAIL_API_KEY', 'MOCK_EMAIL_WEBHOOK_SECRET'] as const;

export const envSchema = z
  .object({
    // Not blankIsUnset: a blank NODE_ENV would turn off secure cookies and the proxy setting, so it stops the boot.
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    PORT: blankIsUnset(z.coerce.number().int().positive().default(3000)),
    /** the address to listen on; 0.0.0.0 by default, live-check rigs set 127.0.0.1 */
    HOST: bindHost,
    ADMIN_USERNAME: required,
    ADMIN_PASSWORD: required,
    WA_BUSINESS_NUMBER: e164,
    SESSION_SECRET: required.refine((v) => v.length >= 32, 'must be at least 32 characters'),
    /** seals the integrations store's secrets (AES-256-GCM); base64 of 32 bytes. Losing it loses every stored secret. */
    SETTINGS_KEY: settingsKey,
    PUBLIC_URL: z.url(),
    /** FD-67: the public website's host; blank means site. + PUBLIC_URL's host (site/host.ts siteHostOf) */
    SITE_HOST: siteHost,
    DATA_DIR: required,
    /** FD-83: first boot only. llm/keys.ts seals each key into the integrations store once, and seeds the models from the
     * provider and model; after that the store is read and these never are. The app boots with none of the four. */
    OPENAI_API_KEY: optional,
    DEEPINFRA_API_KEY: optional,
    LLM_PROVIDER: blankIsUnset(z.enum(['openai', 'deepinfra']).optional()),
    LLM_MODEL: optional,
    /**
     * Comma list of host:port a connector may reach even when it resolves to an internal address (the mocks on
     * localhost, a connector on the private network). Blank means none: every other host must resolve to public addresses.
     */
    CONNECTOR_HOST_ALLOWLIST: optional.transform((v, ctx) => {
      const entries = (v ?? '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
      if (entries.some((e) => !HOST_PORT.test(e))) {
        ctx.addIssue({ code: 'custom', message: 'must be comma-separated host:port entries' });
        return z.NEVER;
      }
      return entries;
    }),
    /** `mocks` creates a connector for each mock at boot (once per role), from MOCKS_URL and the mock tokens; `none` creates none. */
    SEED_CONNECTORS: blankIsUnset(z.enum(['none', 'mocks']).default('none')),
    /** where the app reaches the mocks process, e.g. http://127.0.0.1:4100 (not localhost: see .env.example); required when SEED_CONNECTORS=mocks */
    MOCKS_URL: optional.pipe(httpUrl.optional()),
    /** FD-82: the patient simulator's browser-reachable address (the mocks' /sim page), for the Help page's "Chat as a patient"; served only in fictional mode */
    SIMULATOR_URL: optional.pipe(httpUrl.optional()),
    /** FD-82: where the Help page's "Contact support" writes to; blank disables the button */
    SUPPORT_EMAIL: optional.pipe(z.email().optional()),
    /** the mock Dentrix MCP server's bearer token; required when SEED_CONNECTORS=mocks */
    MOCK_DENTRIX_TOKEN: optional,
    /** the mock eligibility clearinghouse's, payer portals' and referral network's bearer tokens; a missing one seeds no connector for its role */
    MOCK_ELIGIBILITY_TOKEN: blankIsUnset(z.string().trim().optional()),
    MOCK_PAYER_PORTAL_TOKEN: blankIsUnset(z.string().trim().optional()),
    MOCK_REFERRAL_NETWORK_TOKEN: blankIsUnset(z.string().trim().optional()),
    /** FD-70: the mock review platforms' bearer token (a missing one seeds no reviews connector) and the secret that signs their webhooks */
    MOCK_REVIEWS_TOKEN: blankIsUnset(z.string().trim().optional()),
    MOCK_REVIEWS_WEBHOOK_SECRET: mockSecret,
    /** FD-74: the mock search-visibility provider's bearer token; a missing one seeds no visibility connector */
    MOCK_VISIBILITY_TOKEN: blankIsUnset(z.string().trim().optional()),
    /** FD-77: the mock social networks' bearer token (a missing one seeds no social connector) and the secret that signs their webhooks */
    MOCK_SOCIAL_TOKEN: blankIsUnset(z.string().trim().optional()),
    MOCK_SOCIAL_WEBHOOK_SECRET: mockSecret,
    /** FD-73: the mock ad platforms' bearer token (a missing one seeds no ads connector) and the secret that signs their ad-lead webhooks */
    MOCK_ADS_TOKEN: blankIsUnset(z.string().trim().optional()),
    MOCK_ADS_WEBHOOK_SECRET: mockSecret,
    /** the mock SMS and email providers' API keys and webhook secrets (FD-15's seeded channels); required when SEED_CONNECTORS=mocks */
    MOCK_SMS_API_KEY: mockSecret,
    MOCK_SMS_WEBHOOK_SECRET: mockSecret,
    MOCK_EMAIL_API_KEY: mockSecret,
    MOCK_EMAIL_WEBHOOK_SECRET: mockSecret,
    // FD-64: the mock voice channel's, optional (never in MOCK_CHANNEL_SECRETS): a stack without the voice module boots.
    MOCK_VOICE_API_KEY: mockSecret,
    MOCK_VOICE_WEBHOOK_SECRET: mockSecret,
    /** the mocks process's admin bearer token, the same value the mocks use; Play the night (FD-48) needs it to move the mocks' clock and script. Blank is unset. */
    MOCKS_ADMIN_TOKEN: mockSecret,
    /** Only fictional data is supported in this build (spec §11 MUST 5); a live mode is a deliberate later change. */
    DATA_MODE: blankIsUnset(z.enum(['fictional']).default('fictional')),
    AI_PAUSE_HOURS: blankIsUnset(z.coerce.number().positive().default(12)),
    /** how often the CRM pulls Dentrix's changes (FD-18), in ms: default 300000 (five minutes), at least 60000 */
    CRM_SYNC_INTERVAL_MS: blankIsUnset(z.coerce.number().int().min(60_000).default(300_000)),
    /** which install's seed runs at boot: `atlantic` adds Atlantic Dental's staff (FD-6); `none` seeds nothing */
    INSTALL_PROFILE: blankIsUnset(z.enum(['none', 'atlantic']).default('none')),
    /** FD-78: `on` (the default) writes the demo history once, at the first boot after the CRM's first full sync; `off` never does. Atlantic installs in fictional mode only. */
    DEMO_HISTORY: blankIsUnset(z.enum(['on', 'off']).default('on')),
    /** FD-78: the demo history's seed, a whole number from 0 to 4294967295; the same seed and mirror give the same history */
    DEMO_HISTORY_SEED: blankIsUnset(z.coerce.number().int().min(0).max(4_294_967_295).default(20_261_110)),
    /** built web files; defaults to ../web/dist relative to the server package */
    WEB_DIST: optional,
  })
  .superRefine((env, ctx) => {
    // The site on the app's own host would share the staff session's origin (D1).
    if (env.SITE_HOST !== undefined && env.SITE_HOST === new URL(env.PUBLIC_URL).hostname.toLowerCase()) {
      ctx.addIssue({ code: 'custom', path: ['SITE_HOST'], message: "must differ from PUBLIC_URL's host" });
    }
    if (env.SEED_CONNECTORS === 'mocks') {
      const needed = ['MOCKS_URL', 'MOCK_DENTRIX_TOKEN', ...MOCK_CHANNEL_SECRETS] as const;
      for (const name of needed) {
        if (!env[name]) ctx.addIssue({ code: 'custom', path: [name], message: 'is required when SEED_CONNECTORS=mocks' });
      }
    }
  });

export type Env = z.infer<typeof envSchema>;

export type EnvResult = { ok: true; env: Env } | { ok: false; problems: string[] };

/** Parses the environment; problems name each variable (never its value). */
export function parseEnv(source: Record<string, string | undefined>): EnvResult {
  const result = envSchema.safeParse(source);
  if (result.success) return { ok: true, env: result.data };
  const problems = result.error.issues.map((i) => {
    const name = String(i.path[0] ?? 'env');
    const missing = source[name] === undefined || source[name]?.trim() === '';
    return missing ? `${name} is missing` : `${name} ${i.message}`;
  });
  return { ok: false, problems: [...new Set(problems)] };
}

/** For main.ts: exits the process naming each missing or invalid variable. */
export function loadEnvOrExit(source: Record<string, string | undefined> = process.env): Env {
  const result = parseEnv(source);
  if (result.ok) return result.env;
  console.error(`Invalid environment:\n${result.problems.map((p) => `  - ${p}`).join('\n')}`);
  process.exit(1);
}
