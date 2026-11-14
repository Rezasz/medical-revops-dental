import { MODEL_TASKS, type IntegrationCatalog, type IntegrationView, type ModelsView, type ToolRow } from '@contracts';
import { describe, expect, it } from 'vitest';
import { categoryRows, checkLine, errorLabel, modelBlock, refusalLabel, secretLine, statusOf, taskLabel, toolNote } from './model';

// The words are written here as literals, never read back from model.ts: the table is the PM's (consult 59) and the
// plan's, and a change to either side must turn this red.

describe('errorLabel', () => {
  it('names each class in words, and never shows a raw string', () => {
    const lines: [string, string][] = [
      ['unauthorized', 'The provider refused the key.'],
      ['model_not_found', "That model isn't available on this key."],
      ['bad_request', 'The provider refused the request. Check the model name.'],
      ['rate_limited', 'The provider is limiting requests. Try again in a minute.'],
      ['timeout', "The provider didn't answer in time. Try again."],
      ['unavailable', "Couldn't reach the provider. Try again later."],
      ['NoModelKeyError', 'No key is set for this provider. Add one above.'],
      ['blocked', "That address isn't allowed."],
      ['SecretOpenError', "Can't read the saved key — set it again."],
    ];
    for (const [cls, words] of lines) expect(errorLabel(cls), cls).toBe(words);
    // contract_incomplete shows the test's summary of names and counts.
    expect(errorLabel('contract_incomplete', '31 of 32 actions available; missing: list_waitlist')).toBe('31 of 32 actions available; missing: list_waitlist');
    // Anything else, a provider's message included, is the fallback: no raw string reaches the screen.
    for (const raw of ['no_tester', '401 Invented provider text', 'constructor', 'toString', '', null, undefined]) {
      expect(errorLabel(raw), String(raw)).toBe('The test failed.');
    }
    expect(errorLabel('contract_incomplete', null)).toBe('The test failed.');
  });

  it('a refused Check, Test or Sync shows the same words, plus its own for a busy or oversized connector', () => {
    expect(refusalLabel('rate_limited')).toBe('The provider is limiting requests. Try again in a minute.');
    expect(refusalLabel('timeout')).toBe("The provider didn't answer in time. Try again.");
    expect(refusalLabel('busy')).toBe('A test or sync of this connector is running. Try again shortly.');
    expect(refusalLabel('too_many_tools')).toBe('The server lists more than 200 tools.');
    expect(refusalLabel('invented_code')).toBe('The test failed.');
  });

  it('a Check answers in words: the latency when it worked, the class when it failed', () => {
    expect(checkLine({ ok: true, latency_ms: 412 })).toEqual({ ok: true, text: 'Answered in 412 ms' });
    expect(checkLine({ ok: false, error: 'model_not_found' })).toEqual({ ok: false, text: "That model isn't available on this key." });
  });
});

describe('taskLabel', () => {
  it('names every ModelTask', () => {
    expect(Object.fromEntries(MODEL_TASKS.map((t) => [t, taskLabel(t)]))).toEqual({
      patient_chat: 'Patient chat',
      voice_chat: 'Phone calls',
      classify: 'Sorting messages',
      drafting: 'Drafting',
      copilot: '⌘K assistant',
      transcription: 'Voice notes',
      review_reply: 'Review replies',
      content_generate: 'Content',
      content_series: 'Content series',
    });
  });

  it("a task whose provider has no key names the provider, and a ready one has nothing to add", () => {
    const view = {
      choices: { voice_chat: { provider: 'deepinfra', model: 'invented/fast' }, drafting: { provider: 'openai', model: 'invented-4' } },
      ready: { voice_chat: false, drafting: true },
      providers: [
        { provider: 'openai', label: 'OpenAI', key_set: true, enabled: true },
        { provider: 'deepinfra', label: 'DeepInfra', key_set: false, enabled: false },
      ],
    } as unknown as ModelsView;
    expect(modelBlock('voice_chat', view)).toBe('Add a DeepInfra key above');
    expect(modelBlock('drafting', view)).toBeNull();
  });
});

const view = (over: Partial<IntegrationView>): IntegrationView => ({
  id: 1,
  kind: 'connector',
  provider: 'mcp',
  role: 'pms',
  name: 'Invented practice system',
  config: {},
  enabled: true,
  status: 'untested',
  last_tested_at: null,
  last_error_class: null,
  last_test_summary: null,
  secrets: [],
  ...over,
});

describe('categoryRows', () => {
  it("places each integration and role in its category, in the catalog's order", () => {
    const status = (role: string, category: 'practice' | 'growth') => ({
      role,
      label: role,
      integration_id: null,
      name: null,
      state: 'missing' as const,
      last_tested_at: null,
      last_error_class: null,
      last_test_summary: null,
      category,
    });
    const catalog: IntegrationCatalog = {
      categories: [
        { key: 'ai', label: 'AI models', providers: [], rows: [12, 11] },
        { key: 'channels', label: 'Channels', providers: [], rows: [21] },
        { key: 'practice', label: 'Practice systems', providers: [], rows: [31, 99] },
        { key: 'growth', label: 'Growth platforms', providers: [], rows: [] },
      ],
      roles: [status('pms', 'practice'), status('ads', 'growth'), status('eligibility', 'practice')],
      data_mode: 'fictional',
    };
    const integrations = [
      view({ id: 11, kind: 'llm', provider: 'openai', role: null }),
      view({ id: 12, kind: 'llm', provider: 'deepinfra', role: null }),
      view({ id: 21, kind: 'channel', provider: 'mock_sms', role: 'sms' }),
      view({ id: 31 }),
    ];
    const out = categoryRows(catalog, integrations);
    expect(out.map((c) => [c.key, c.label, c.rows.map((r) => r.id), c.roles.map((r) => r.role)])).toEqual([
      ['ai', 'AI models', [12, 11], []],
      ['channels', 'Channels', [21], []],
      // 99 is in the catalog but not in the list (removed between the two reads): it is left out, not shown empty.
      ['practice', 'Practice systems', [31], ['pms', 'eligibility']],
      ['growth', 'Growth platforms', [], ['ads']],
    ]);
  });
});

describe('a row', () => {
  it('shows untested muted, ok with its summary, and an error as its class in words', () => {
    expect(statusOf(view({ status: 'untested' }))).toEqual({ tone: 'muted', label: 'Not tested' });
    expect(statusOf(view({ status: 'ok', last_test_summary: '32 of 32 actions available' }))).toEqual({ tone: 'green', label: '32 of 32 actions available' });
    expect(statusOf(view({ status: 'ok', last_test_summary: null }))).toEqual({ tone: 'green', label: 'Working' });
    expect(statusOf(view({ status: 'error', last_error_class: 'unavailable', last_test_summary: 'invented summary' }))).toEqual({
      tone: 'orange',
      label: "Couldn't reach the provider. Try again later.",
    });
    expect(statusOf(view({ status: 'error', last_error_class: 'contract_incomplete', last_test_summary: '31 of 32 actions available; blocked: get_practice' }))).toEqual({
      tone: 'orange',
      label: '31 of 32 actions available; blocked: get_practice',
    });
  });

  it('says whether a secret is set, never its value', () => {
    expect(secretLine({ name: 'api_key', set: false, updated_at: null })).toBe('Not set');
    expect(secretLine({ name: 'api_key', set: true, updated_at: '2026-11-14T09:00:00.000Z' })).toBe('Set · updated 14 Nov 2026');
  });

  it('greys a tool outside the contract and one the server stopped listing, each with its reason', () => {
    const tool = (over: Partial<ToolRow>): ToolRow => ({ tool: 't', in_contract: true, schema_ok: true, allowed: true, required: true, listed: true, synced_at: '2026-11-14T09:00:00.000Z', ...over });
    expect(toolNote(tool({}))).toBeNull();
    expect(toolNote(tool({ in_contract: false, required: false, allowed: false }))).toBe('Not used by Medical RevOps');
    expect(toolNote(tool({ listed: false, allowed: false }))).toBe('Not listed by the server');
    expect(toolNote(tool({ schema_ok: false }))).toBe("Its inputs don't match the contract");
  });
});
