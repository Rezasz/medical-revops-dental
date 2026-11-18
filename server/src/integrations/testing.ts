// The per-provider tester registry (spec §6.2) and the runner behind POST /api/integrations/:id/test. FD-12
// registers connectors, FD-15 channels. A tester reads the secrets it needs through `secret`; what comes back is a
// status, an error class name and a short summary of names and counts, never a secret or a value.

import { infobipSmsTester, mockEmailTester, mockSmsTester, twilioSmsTester } from '../channels/registry.js';
import { mcpContractTester } from '../connectors/registry.js';
import type { IntegrationView } from '../contracts.js';
import { llmKeyTester } from '../llm/tester.js';
import type { IntegrationTestResult } from './store.js';

export type { IntegrationTestResult } from './store.js';

export type IntegrationTester = (
  view: IntegrationView,
  secret: (name: string) => string | null,
  signal: AbortSignal,
) => Promise<IntegrationTestResult>;

/** Keyed by provider; one entry per line. */
export const INTEGRATION_TESTERS: Partial<Record<string, IntegrationTester>> = {
  mcp: mcpContractTester,
  mock_sms: mockSmsTester,
  mock_email: mockEmailTester,
  twilio_sms: twilioSmsTester,
  infobip_sms: infobipSmsTester,
  openai: llmKeyTester,
  deepinfra: llmKeyTester,
};

export const TEST_TIMEOUT_MS = 15_000;

/** A piece this long of a secret, in any case, counts as the secret; a shorter secret counts whole. */
const SECRET_WINDOW = 8;

/**
 * The value's base64 and base64url as they read after `lead` other bytes (a Basic auth header's `user:`), with the
 * characters that mix in those bytes, or the padding or whatever follows, trimmed off: the part any such encoding holds.
 */
function offsetForms(bytes: Buffer, lead: 1 | 2): string[] {
  const shifted = Buffer.concat([Buffer.alloc(lead), bytes]);
  const head = lead === 1 ? 2 : 3;
  const tail = shifted.length % 3 === 0 ? 0 : 1;
  return [shifted.toString('base64'), shifted.toString('base64url')].map((form) => {
    const bare = form.replace(/=+$/, '');
    return bare.slice(head, bare.length - tail);
  });
}

/** Every lower-cased window of each value the tester read, and of its base64 and base64url forms at offsets 0, 1 and 2. */
function secretPieces(values: readonly string[]): string[] {
  const pieces = new Set<string>();
  for (const value of values) {
    const bytes = Buffer.from(value, 'utf8');
    // An offset form is a trimmed part of an encoding, so only its full windows count; a short one would match
    // too much.
    const whole = [value, bytes.toString('base64'), bytes.toString('base64url')];
    for (const form of [...whole, ...offsetForms(bytes, 1), ...offsetForms(bytes, 2)]) {
      const lower = form.toLowerCase();
      if (whole.includes(form) && lower.length <= SECRET_WINDOW) pieces.add(lower);
      for (let i = 0; i + SECRET_WINDOW <= lower.length; i++) pieces.add(lower.slice(i, i + SECRET_WINDOW));
    }
  }
  return [...pieces];
}

/** The class name of whatever a tester threw: anything that is not an Error, or whose name cannot be read, is "Error". */
function classOf(err: unknown): string {
  try {
    if (!(err instanceof Error)) return 'Error';
    // A subclass that does not set its own name still reports its class (recordTest keeps only plain names).
    const name: unknown = err.name !== 'Error' ? err.name : err.constructor.name;
    return typeof name === 'string' ? name : 'Error';
  } catch {
    return 'Error';
  }
}

/** The fields of a tester's result, read once; null when the result is not an object or a field cannot be read. */
function fieldsOf(result: unknown): { ok: boolean; summary: unknown; errorClass: unknown } | null {
  if (typeof result !== 'object' || result === null) return null;
  try {
    const r = result as Record<string, unknown>;
    const ok = r.ok === true;
    return { ok, summary: r.summary, errorClass: ok ? null : r.errorClass };
  } catch {
    return null;
  }
}

/**
 * Runs a tester under a 15 s limit. A tester that throws or runs over is a failure with its class name
 * (TimeoutError for the limit); its message is dropped, since it may quote a secret. When the error class or the
 * summary holds a piece of a secret the tester read (see secretPieces), the summary is dropped and the class becomes
 * "Error": a tester that leaked into one field is trusted with neither. A summary that is not a string is dropped.
 */
export async function runIntegrationTester(
  tester: IntegrationTester,
  view: IntegrationView,
  secret: (name: string) => string | null,
  timeoutMs = TEST_TIMEOUT_MS,
): Promise<IntegrationTestResult> {
  const read: string[] = [];
  const tracked = (name: string): string | null => {
    const value = secret(name);
    if (value) read.push(value);
    return value;
  };
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<IntegrationTestResult>((resolve) => {
    timer = setTimeout(() => {
      // Settle first: a tester that answers inside its abort listener must not win the race.
      resolve({ ok: false, errorClass: 'TimeoutError' });
      controller.abort();
    }, timeoutMs);
  });
  let result: IntegrationTestResult;
  try {
    result = await Promise.race([tester(view, tracked, controller.signal), timeout]);
  } catch (err) {
    result = { ok: false, errorClass: classOf(err) };
  } finally {
    clearTimeout(timer);
  }
  // A tester is outside code: check the shapes it returned rather than trust its types.
  const fields = fieldsOf(result);
  if (!fields) return { ok: false, errorClass: 'Error' };
  const { summary, errorClass } = fields;
  const pieces = secretPieces(read);
  const quotes = (text: unknown): boolean => typeof text === 'string' && pieces.some((p) => text.toLowerCase().includes(p));
  const leaked = quotes(summary) || quotes(errorClass);
  const kept = typeof summary === 'string' && !leaked ? { summary } : {};
  if (fields.ok) return { ok: true, ...kept };
  return { ok: false, errorClass: typeof errorClass === 'string' && !leaked ? errorClass : 'Error', ...kept };
}
