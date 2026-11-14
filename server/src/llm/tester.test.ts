import { describe, expect, it } from 'vitest';
import type { IntegrationView } from '../contracts.js';
import { INTEGRATION_TESTERS, runIntegrationTester } from '../integrations/testing.js';
import { createLlmKeyTester, llmKeyTester } from './tester.js';

// The answers are the minimal shapes the OpenAI SDK parses (a model list, an error body), not captured provider
// traffic: tests never call a real provider. An invented key, shaped like no provider's.
const KEY = 'tester-key-for-tests-5501';

const view = (provider: 'openai' | 'deepinfra'): IntegrationView => ({
  id: 7,
  kind: 'llm',
  provider,
  role: null,
  name: 'Invented model row',
  config: {},
  enabled: false,
  status: 'untested',
  last_tested_at: null,
  last_error_class: null,
  last_test_summary: null,
  secrets: [{ name: 'api_key', set: true, updated_at: '2026-11-14T00:00:00.000Z' }],
});

function answering(status: number, body: unknown) {
  const seen: { url: string; auth: string | null }[] = [];
  const fetch = (async (input: string | URL, init?: RequestInit) => {
    seen.push({ url: String(input), auth: new Headers(init?.headers).get('authorization') });
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as typeof globalThis.fetch;
  return { seen, tester: createLlmKeyTester({ fetch }) };
}

const secret = (name: string) => (name === 'api_key' ? KEY : null);

describe('llmKeyTester', () => {
  it('is the Test of both LLM providers', () => {
    expect(INTEGRATION_TESTERS.openai).toBe(llmKeyTester);
    expect(INTEGRATION_TESTERS.deepinfra).toBe(llmKeyTester);
  });

  it("lists the provider's models with the row's own key and reports a count", async () => {
    const a = answering(200, { object: 'list', data: [{ id: 'm-1', object: 'model', created: 1, owned_by: 'x' }, { id: 'm-2', object: 'model', created: 1, owned_by: 'x' }] });
    expect(await runIntegrationTester(a.tester, view('deepinfra'), secret)).toEqual({ ok: true, summary: '2 models available' });
    expect(a.seen).toEqual([{ url: 'https://api.deepinfra.com/v1/openai/models', auth: `Bearer ${KEY}` }]);
    const b = answering(200, { object: 'list', data: [] });
    expect(await runIntegrationTester(b.tester, view('openai'), secret)).toEqual({ ok: true, summary: '0 models available' });
    expect(b.seen[0]?.url).toBe('https://api.openai.com/v1/models');
  });

  it('a refusal is a class, never the provider message, and is not retried', async () => {
    const cases: [number, string][] = [
      [401, 'unauthorized'],
      [403, 'unauthorized'],
      [404, 'model_not_found'],
      [429, 'rate_limited'],
      [500, 'unavailable'],
      [503, 'unavailable'],
    ];
    for (const [status, errorClass] of cases) {
      const a = answering(status, { error: { message: `Incorrect API key provided: ${KEY}` } });
      const result = await runIntegrationTester(a.tester, view('openai'), secret);
      expect(result, String(status)).toEqual({ ok: false, errorClass });
      expect(a.seen, String(status)).toHaveLength(1);
    }
  });

  it('a connection that fails is unavailable, and no key is refused before any request', async () => {
    const down = createLlmKeyTester({ fetch: (async () => Promise.reject(new TypeError('fetch failed'))) as typeof globalThis.fetch });
    expect(await runIntegrationTester(down, view('openai'), secret)).toEqual({ ok: false, errorClass: 'unavailable' });
    const a = answering(200, { object: 'list', data: [] });
    expect(await runIntegrationTester(a.tester, view('openai'), () => null)).toEqual({ ok: false, errorClass: 'unauthorized', summary: 'No key set' });
    expect(a.seen).toEqual([]);
  });

  it('a test that runs past its time is a timeout', async () => {
    const hang = createLlmKeyTester({
      fetch: ((_input: string | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        })) as typeof globalThis.fetch,
    });
    expect(await runIntegrationTester(hang, view('openai'), secret, 50)).toEqual({ ok: false, errorClass: 'TimeoutError' });
  });
});
