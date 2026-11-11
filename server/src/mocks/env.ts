import { isIP } from 'node:net';
import { z } from 'zod';

// The mocks process has its own env, separate from the app's: it never reads the app's variables.
// The .env.example ships these blank, so a blank optional value counts as unset.

const blankIsUnset = (v: unknown): unknown => (typeof v === 'string' && v.trim() === '' ? undefined : v);
const optional = <T extends z.ZodType>(schema: T) => z.preprocess(blankIsUnset, schema);

const required = z.string().trim().min(1, 'is required');

function validZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export const mocksEnvSchema = z
  .object({
    MOCKS_PORT: optional(z.coerce.number().int().min(0).max(65535).default(4100)),
    /** The address to listen on: an IPv4 or IPv6 literal, 0.0.0.0 by default; a name such as localhost is refused. */
    MOCKS_HOST: optional(z.string().trim().refine((v) => isIP(v) !== 0, 'must be an IPv4 or IPv6 address').default('0.0.0.0')),
    MOCKS_DATA_DIR: required,
    MOCKS_ADMIN_TOKEN: required.refine((v) => v.length >= 32, 'must be at least 32 characters'),
    MOCKS_SEED: optional(z.coerce.number().int().default(20261110)),
    MOCKS_TIME_ZONE: optional(z.string().trim().refine(validZone, 'must be an IANA time zone').default('America/Phoenix')),
    /** Where the app reaches the mocks; follows the port when it is not set. */
    MOCKS_PUBLIC_URL: optional(z.url().optional()),
    /** Where the messaging mocks post their signed webhooks, e.g. http://localhost:3000/webhooks; unset means none are sent. */
    MOCKS_APP_WEBHOOK_BASE: optional(z.url().optional()),
  })
  .transform((v) => ({ ...v, MOCKS_PUBLIC_URL: v.MOCKS_PUBLIC_URL ?? `http://localhost:${v.MOCKS_PORT}` }));

export type MocksEnv = z.infer<typeof mocksEnvSchema>;

export type MocksEnvResult = { ok: true; env: MocksEnv } | { ok: false; problems: string[] };

/** Parses the environment; problems name each variable and never its value. */
export function parseMocksEnv(source: NodeJS.ProcessEnv): MocksEnvResult {
  const result = mocksEnvSchema.safeParse(source);
  if (result.success) return { ok: true, env: result.data };
  const problems = result.error.issues.map((i) => {
    const name = String(i.path[0] ?? 'env');
    const missing = source[name] === undefined || source[name]?.trim() === '';
    return missing ? `${name} is missing` : `${name} ${i.message}`;
  });
  return { ok: false, problems: [...new Set(problems)] };
}

/** For main.ts: exits the process naming each missing or invalid variable. */
export function loadMocksEnvOrExit(source: NodeJS.ProcessEnv = process.env): MocksEnv {
  const result = parseMocksEnv(source);
  if (result.ok) return result.env;
  console.error(`Invalid mocks environment:\n${result.problems.map((p) => `  - ${p}`).join('\n')}`);
  process.exit(1);
}
