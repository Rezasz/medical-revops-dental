import { describe, expect, it } from 'vitest';
import type { IntegrationView } from '../contracts.js';
import { runIntegrationTester, type IntegrationTester } from './testing.js';

// Stand-ins, not credentials, built at run time. The first has characters whose base64 holds '/' and '+', so its
// base64 and base64url forms differ.
const VALUE = ['Kq7?', 'Standin', '>?', 'Zr42', '~Wm9'].join('');
const SHORT = ['Ab', '3?Zq'].join('');
const B64 = Buffer.from(VALUE).toString('base64');
const B64URL = Buffer.from(VALUE).toString('base64url');

const view: IntegrationView = {
  id: 1,
  kind: 'llm',
  provider: 'openai',
  role: null,
  name: 'Main model',
  config: {},
  enabled: false,
  status: 'untested',
  last_tested_at: null,
  last_error_class: null,
  last_test_summary: null,
  secrets: [{ name: 'api_key', set: true, updated_at: null }],
};

const secrets: Record<string, string> = { api_key: VALUE, short: SHORT };
const run = (tester: IntegrationTester) => runIntegrationTester(tester, view, (name) => secrets[name] ?? null, 1_000);

/** A tester that reads the key, then answers with the given result. */
const answering =
  (result: (key: string) => unknown, name = 'api_key'): IntegrationTester =>
  async (_v, secret) =>
    result(secret(name) ?? '') as Awaited<ReturnType<IntegrationTester>>;

/** An 8-character window of `form` around its first character from `chars`, which `other` does not hold. */
function windowAround(form: string, chars: RegExp, other: string): string {
  const at = form.search(chars);
  expect(at, form).toBeGreaterThanOrEqual(0);
  const start = Math.max(0, Math.min(at - 3, form.length - 8));
  const piece = form.slice(start, start + 8);
  expect(other.toLowerCase().includes(piece.toLowerCase()), piece).toBe(false);
  return piece;
}

describe('runIntegrationTester', () => {
  it('a secret used as the error class is stored as Error, thrown or returned', async () => {
    const thrown = await run(async (_v, secret) => {
      const err = new Error('refused');
      err.name = secret('api_key') ?? '';
      throw err;
    });
    expect(thrown).toEqual({ ok: false, errorClass: 'Error' });

    class Wrapped extends Error {}
    const wrapped = await run(async (_v, secret) => {
      const err = new Wrapped('refused');
      err.name = `Auth${secret('api_key') ?? ''}`;
      throw err;
    });
    expect(wrapped).toEqual({ ok: false, errorClass: 'Error' });

    expect(await run(answering((key) => ({ ok: false, errorClass: key })))).toEqual({ ok: false, errorClass: 'Error' });
    expect(await run(answering((key) => ({ ok: false, errorClass: key.toUpperCase().slice(2, 12) })))).toEqual({
      ok: false,
      errorClass: 'Error',
    });
    // A tester that put a secret in either field is trusted with neither.
    expect(await run(answering((key) => ({ ok: false, errorClass: key, summary: '0 of 3 models available' })))).toEqual({
      ok: false,
      errorClass: 'Error',
    });
  });

  it('a summary holding the secret in any common form is dropped', async () => {
    const base64Piece = windowAround(B64, /[+/]/, B64URL);
    const base64UrlPiece = windowAround(B64URL, /[-_]/, B64);
    const forms: Record<string, string> = {
      exact: VALUE,
      upper: VALUE.toUpperCase(),
      lower: VALUE.toLowerCase(),
      first12: VALUE.slice(0, 12),
      last8: VALUE.slice(-8),
      base64: B64,
      base64Piece,
      base64url: B64URL,
      base64UrlPiece,
    };
    for (const [form, text] of Object.entries(forms)) {
      expect(await run(answering(() => ({ ok: true, summary: `3 models; key ${text} ok` }))), form).toEqual({ ok: true });
    }
    // A failure whose summary holds the secret loses its class too: the tester is trusted with neither field.
    for (const [form, text] of Object.entries(forms)) {
      expect(await run(answering(() => ({ ok: false, errorClass: 'AuthError', summary: `key ${text}` }))), form).toEqual({
        ok: false,
        errorClass: 'Error',
      });
    }
    // A value shorter than the window is matched whole.
    expect(await run(answering(() => ({ ok: true, summary: `key ${SHORT.toLowerCase()}` }), 'short'))).toEqual({ ok: true });
  });

  it('a summary with no secret in it is kept', async () => {
    expect(await run(answering(() => ({ ok: true, summary: '3 of 3 models available' })))).toEqual({
      ok: true,
      summary: '3 of 3 models available',
    });
    expect(await run(answering(() => ({ ok: false, errorClass: 'AuthError', summary: '0 of 3 models available' })))).toEqual({
      ok: false,
      errorClass: 'AuthError',
      summary: '0 of 3 models available',
    });
    // A seven-character piece is below the window, so it does not count as the secret.
    expect(await run(answering(() => ({ ok: true, summary: `piece ${VALUE.slice(4, 11)}` })))).toEqual({
      ok: true,
      summary: `piece ${VALUE.slice(4, 11)}`,
    });
  });

  it('a thrown value that is not an Error gives Error', async () => {
    expect(
      await run(async () => {
        throw 'boom';
      }),
    ).toEqual({ ok: false, errorClass: 'Error' });
    expect(
      await run(async (_v, secret) => {
        throw { name: secret('api_key') };
      }),
    ).toEqual({ ok: false, errorClass: 'Error' });
    // An Error subclass still reports its class.
    expect(
      await run(async () => {
        throw new RangeError('out of range');
      }),
    ).toEqual({ ok: false, errorClass: 'RangeError' });
  });

  it('a summary that is not a string is dropped without a TypeError', async () => {
    expect(await run(answering(() => ({ ok: true, summary: 42 })))).toEqual({ ok: true });
    expect(await run(answering((key) => ({ ok: true, summary: { toString: () => key } })))).toEqual({ ok: true });
    expect(await run(answering(() => ({ ok: false, errorClass: 'AuthError', summary: null })))).toEqual({
      ok: false,
      errorClass: 'AuthError',
    });
  });

  it('odd tester results become an Error result, never a throw', async () => {
    // Settled, so a runner that throws fails this test's assertion rather than the test itself.
    const settle = (tester: IntegrationTester) =>
      run(tester).then(
        (value) => ({ value }),
        (err: unknown) => ({ threw: err instanceof Error ? err.constructor.name : typeof err }),
      );
    const error = { value: { ok: false, errorClass: 'Error' } };
    type Result = Awaited<ReturnType<IntegrationTester>>;
    expect(await settle(async () => undefined as unknown as Result), 'undefined').toEqual(error);
    expect(await settle(async () => null as unknown as Result), 'null').toEqual(error);
    const throwingSummary = {
      ok: true,
      get summary(): string {
        throw new RangeError('no summary');
      },
    };
    expect(await settle(async () => throwingSummary as Result), 'summary getter').toEqual(error);
    expect(
      await settle(async () => {
        const err = new Error('refused');
        Object.defineProperty(err, 'name', {
          get(): string {
            throw new TypeError('no name');
          },
        });
        throw err;
      }),
      'name getter',
    ).toEqual(error);
  });

  it('a secret base64-encoded after one or two leading bytes is caught', async () => {
    const bytes = Buffer.from(VALUE, 'utf8');
    const forms: Record<string, string> = {};
    for (const prefix of ['x', 'x:']) {
      const encoded = Buffer.concat([Buffer.from(prefix, 'utf8'), bytes]);
      forms[`base64 after ${prefix}`] = encoded.toString('base64');
      forms[`base64url after ${prefix}`] = encoded.toString('base64url');
      // As a Basic auth header would carry it, with more after the value.
      forms[`basic header after ${prefix}`] = `Basic ${Buffer.concat([encoded, Buffer.from('@host')]).toString('base64')}`;
    }
    for (const [form, text] of Object.entries(forms)) {
      expect(await run(answering(() => ({ ok: true, summary: `echoed ${text}` }))), form).toEqual({ ok: true });
      expect(await run(answering(() => ({ ok: false, errorClass: 'AuthError', summary: `echoed ${text}` }))), form).toEqual({
        ok: false,
        errorClass: 'Error',
      });
    }
    // The harmless summaries still pass.
    for (const summary of ['3 of 3 models available', '0 of 3 models available', '11 of 11 actions available', `piece ${VALUE.slice(4, 11)}`]) {
      expect(await run(answering(() => ({ ok: true, summary }))), summary).toEqual({ ok: true, summary });
    }
  });
});
