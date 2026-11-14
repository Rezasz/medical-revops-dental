// The `openai` and `deepinfra` rows' Test (FD-83): one request with the row's own key, which lists the provider's
// models, so a key can be tested before the row is enabled. The answer is a class and a count, never the provider's
// message, which may quote the key.

import OpenAI from 'openai';
import type { LlmProvider } from '../contracts.js';
import type { IntegrationTester } from '../integrations/testing.js';
import { DEEPINFRA_BASE_URL, llmErrorClass } from './index.js';

/** `fetch` is the tests' transport seam; production passes none. */
export function createLlmKeyTester(opts: { fetch?: typeof globalThis.fetch } = {}): IntegrationTester {
  return async (view, secret, signal) => {
    const provider = view.provider as LlmProvider;
    const apiKey = secret('api_key');
    if (!apiKey) return { ok: false, errorClass: 'unauthorized', summary: 'No key set' };
    const client = new OpenAI({
      apiKey,
      ...(provider === 'deepinfra' ? { baseURL: DEEPINFRA_BASE_URL } : {}),
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
      maxRetries: 0,
    });
    try {
      const page = await client.models.list({ signal });
      const count = page.data.length;
      return { ok: true, summary: `${count} ${count === 1 ? 'model' : 'models'} available` };
    } catch (err) {
      return { ok: false, errorClass: llmErrorClass(err) };
    }
  };
}

export const llmKeyTester: IntegrationTester = createLlmKeyTester();
