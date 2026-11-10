import { z } from 'zod';
import { parseSettingsKey } from './integrations/crypto.js';
import { anyPhone, normalisePhone } from './lib/phone.js';

const required = z.string().trim().min(1, 'is required');
const e164 = required.refine((v) => normalisePhone(v) === v, 'must be E.164, e.g. +16025550123');
// The admin's own number may be one the phone library does not know yet; alerts still go to it.
const anyNumber = required.transform((v, ctx) => {
  const phone = anyPhone(v);
  if (phone) return phone;
  ctx.addIssue({ code: 'custom', message: 'must be a phone number, e.g. +16025550123' });
  return z.NEVER;
});
// The message names the rule only; parseEnv prefixes the variable's name and never its value.
const settingsKey = required.refine((v) => {
  try {
    parseSettingsKey(v);
    return true;
  } catch {
    return false;
  }
}, 'must be base64 of exactly 32 bytes (openssl rand -base64 32)');
const optional = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? v : undefined));

const mcpServer = z.object({
  name: z.string().regex(/^[A-Za-z0-9_-]+$/, 'name must be letters, digits, _ or -'),
  url: z.url(),
  headers: z.record(z.string(), z.string()).default({}),
});

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    ADMIN_USERNAME: required,
    ADMIN_PASSWORD: required,
    ADMIN_MOBILE: anyNumber,
    WA_BUSINESS_NUMBER: e164,
    SESSION_SECRET: required.refine((v) => v.length >= 32, 'must be at least 32 characters'),
    /** seals the integrations store's secrets (AES-256-GCM); base64 of 32 bytes. Losing it loses every stored secret. */
    SETTINGS_KEY: settingsKey,
    PUBLIC_URL: z.url(),
    DATA_DIR: required,
    OPENAI_API_KEY: optional,
    DEEPINFRA_API_KEY: optional,
    LLM_PROVIDER: z.enum(['openai', 'deepinfra']),
    LLM_MODEL: required,
    /** Blank or unset means no connectors. */
    MCP_SERVERS: optional.transform((v, ctx) => {
      if (v === undefined) return [];
      let parsed: unknown;
      try {
        parsed = JSON.parse(v);
      } catch {
        ctx.addIssue({ code: 'custom', message: 'must be a JSON array of {name, url, headers}' });
        return z.NEVER;
      }
      const result = z.array(mcpServer).safeParse(parsed);
      if (!result.success) {
        ctx.addIssue({ code: 'custom', message: 'must be a JSON array of {name, url, headers}' });
        return z.NEVER;
      }
      return result.data;
    }),
    /** Optional allowlist of {server}__{tool} names the AI may use; blank offers every tool. */
    MCP_TOOLS: optional.transform((v, ctx) => {
      if (v === undefined) return undefined;
      const names = v.split(',').map((n) => n.trim()).filter(Boolean);
      if (names.some((n) => !/^[A-Za-z0-9_-]+__[A-Za-z0-9_.-]+$/.test(n))) {
        ctx.addIssue({ code: 'custom', message: 'must be comma-separated {server}__{tool} names' });
        return z.NEVER;
      }
      return names.length ? names : undefined;
    }),
    /** Only fictional data is supported in this build (spec §11 MUST 5); a live mode is a deliberate later change. */
    DATA_MODE: z.enum(['fictional']).default('fictional'),
    AI_PAUSE_HOURS: z.coerce.number().positive().default(12),
    /** which install's seed runs at boot: `atlantic` adds Atlantic Dental's staff (FD-6); `none` seeds nothing */
    INSTALL_PROFILE: z.enum(['none', 'atlantic']).default('none'),
    /** built web files; defaults to ../web/dist relative to the server package */
    WEB_DIST: optional,
  })
  .superRefine((env, ctx) => {
    const key = env.LLM_PROVIDER === 'openai' ? 'OPENAI_API_KEY' : 'DEEPINFRA_API_KEY';
    if (!env[key]) ctx.addIssue({ code: 'custom', path: [key], message: `is required when LLM_PROVIDER=${env.LLM_PROVIDER}` });
  });

export type Env = z.infer<typeof envSchema>;
export type McpServerConfig = Env['MCP_SERVERS'][number];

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
