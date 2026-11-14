// @vitest-environment jsdom
// The page's failures read as words (FD-83, PM consult 59): a row's failed test, a refused Test and a failed Check show
// their class through errorLabel, never the server's or a provider's text. The stub answers the API's contract shapes;
// the page and its rows make the requests. Every name and message here is invented.
import type { IntegrationCatalog, IntegrationView, ModelsView, ToolsView } from '@contracts';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IntegrationsPage } from './index';

const SERVER_TEXT = 'Invented server text 5501';

const provider = (p: string, label: string, kind: 'llm' | 'connector', roles: string[], secrets: string[]) => ({
  provider: p,
  label,
  kind,
  roles,
  secrets,
  secret_labels: Object.fromEntries(secrets.map((s) => [s, s === 'api_key' ? 'API key' : 'Auth header'])),
  config: kind === 'connector' ? [{ name: 'url', label: 'Server URL', type: 'url' as const }] : [],
  badge: null,
  built_in: false,
});

const CATALOG: IntegrationCatalog = {
  categories: [
    { key: 'ai', label: 'AI models', providers: [provider('openai', 'OpenAI', 'llm', [], ['api_key']), provider('deepinfra', 'DeepInfra', 'llm', [], ['api_key'])], rows: [1] },
    { key: 'channels', label: 'Channels', providers: [], rows: [] },
    { key: 'practice', label: 'Practice systems', providers: [provider('mcp', 'MCP connector', 'connector', ['pms'], ['auth_header'])], rows: [2] },
    { key: 'growth', label: 'Growth platforms', providers: [], rows: [] },
  ],
  roles: [
    { role: 'pms', label: 'Practice management', integration_id: 2, name: 'Invented PMS', state: 'error', last_tested_at: '2026-11-14T09:00:00.000Z', last_error_class: 'blocked', last_test_summary: null, category: 'practice' },
  ],
  data_mode: 'fictional',
};

const row = (over: Partial<IntegrationView>): IntegrationView => ({
  id: 1,
  kind: 'llm',
  provider: 'openai',
  role: null,
  name: 'Invented OpenAI',
  config: {},
  enabled: true,
  status: 'ok',
  last_tested_at: '2026-11-14T09:00:00.000Z',
  last_error_class: null,
  last_test_summary: '12 models available',
  secrets: [{ name: 'api_key', set: true, updated_at: '2026-11-14T09:00:00.000Z' }],
  ...over,
});

const ROWS: IntegrationView[] = [
  row({}),
  row({
    id: 2,
    kind: 'connector',
    provider: 'mcp',
    role: 'pms',
    name: 'Invented PMS',
    config: { url: 'http://127.0.0.1:9/mcp' },
    status: 'error',
    last_error_class: 'blocked',
    last_test_summary: null,
    secrets: [{ name: 'auth_header', set: false, updated_at: null }],
  }),
];

const choice = (provider: 'openai' | 'deepinfra', model: string) => ({ provider, model });
const MODELS: ModelsView = {
  choices: {
    patient_chat: choice('openai', 'invented-chat'),
    voice_chat: choice('deepinfra', 'invented/fast'),
    classify: choice('deepinfra', 'invented/fast'),
    drafting: choice('deepinfra', 'invented/fast'),
    copilot: choice('deepinfra', 'invented/fast'),
    transcription: choice('deepinfra', 'invented/whisper'),
    review_reply: choice('deepinfra', 'invented/fast'),
    content_generate: choice('deepinfra', 'invented/fast'),
    content_series: choice('deepinfra', 'invented/fast'),
  },
  ready: { patient_chat: true, voice_chat: false, classify: false, drafting: false, copilot: false, transcription: false, review_reply: false, content_generate: false, content_series: false },
  defaults: {} as ModelsView['defaults'],
  providers: [
    { provider: 'openai', label: 'OpenAI', key_set: true, enabled: true },
    { provider: 'deepinfra', label: 'DeepInfra', key_set: false, enabled: false },
  ],
};

const tool = (name: string, over: Partial<ToolsView['rows'][number]> = {}) => ({
  tool: name,
  in_contract: true,
  schema_ok: true,
  allowed: true,
  required: true,
  listed: true,
  synced_at: '2026-11-14T09:00:00.000Z',
  ...over,
});
const TOOLS: ToolsView = {
  rows: [tool('get_practice'), tool('book_appointment', { listed: false, allowed: false }), tool('drop_tables', { in_contract: false, required: false, allowed: false })],
  check: { available: 1, total: 2, missing: ['book_appointment'], mismatched: [], blocked: [] },
  summary: '1 of 2 actions available; missing: book_appointment',
};

let requests: string[] = [];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  requests = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: { method?: string }) => {
      const key = `${init?.method ?? 'GET'} ${url}`;
      requests.push(key);
      // A page that reads in a loop would never settle: cut it off, so the test ends on its own expect.
      if (requests.length > 40) return new Promise<Response>(() => {});
      switch (key) {
        case 'GET /api/integrations/catalog':
          return json(CATALOG);
        case 'GET /api/integrations':
          return json({ integrations: ROWS });
        case 'GET /api/integrations/models':
          return json(MODELS);
        case 'GET /api/integrations/2/tools':
          return json(TOOLS);
        case 'POST /api/integrations/2/test':
          return json({ error: 'rate_limited', message: SERVER_TEXT }, 429);
        case 'POST /api/integrations/models/check':
          return json({ ok: false, error: 'model_not_found' });
        default:
          return json({ error: 'not_found', message: SERVER_TEXT }, 404);
      }
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('IntegrationsPage', () => {
  it("a failed test shows its class in words, and never the server's text", async () => {
    render(<IntegrationsPage />);
    const pms = within(await screen.findByRole('region', { name: 'Invented PMS' }));
    // The last test's class, on the status pill and under the row.
    expect(pms.getAllByText("That address isn't allowed.").length).toBe(2);
    // A refused Test: the class's words, never the refusal's message.
    fireEvent.click(pms.getByRole('button', { name: 'Test' }));
    expect(await pms.findByText('The provider is limiting requests. Try again in a minute.')).not.toBeNull();
    expect(requests).toContain('POST /api/integrations/2/test');
    expect(document.body.textContent).not.toContain(SERVER_TEXT);
  });

  it('an unlisted tool is greyed with its reason and keeps its toggle, and one outside the contract cannot be turned on', async () => {
    render(<IntegrationsPage />);
    const tools = within(await screen.findByRole('list', { name: 'Tools' }));
    expect(tools.getByText('Not listed by the server').closest('li')?.className).toContain('ig-tool--greyed');
    expect((tools.getByRole('switch', { name: 'Allow book_appointment' }) as HTMLInputElement).disabled).toBe(false);
    expect((tools.getByRole('switch', { name: 'Allow book_appointment' }) as HTMLInputElement).checked).toBe(false);
    expect(tools.getByText('Not used by Medical RevOps').closest('li')?.className).toContain('ig-tool--greyed');
    expect((tools.getByRole('switch', { name: 'Allow drop_tables' }) as HTMLInputElement).disabled).toBe(true);
    expect((tools.getByRole('switch', { name: 'Allow get_practice' }) as HTMLInputElement).checked).toBe(true);
  });

  it('a category link lands on its category once the catalog loads', async () => {
    const scrolled: string[] = [];
    Element.prototype.scrollIntoView = vi.fn(function (this: Element) {
      scrolled.push(this.id);
    });
    window.history.replaceState(null, '', '/settings/integrations#ig-practice');
    render(<IntegrationsPage />);
    // Nothing is drawn yet, so there is nothing to land on.
    expect(scrolled).toEqual([]);
    await screen.findByRole('region', { name: 'Invented PMS' });
    expect(scrolled).toEqual(['ig-practice']);
  });

  it('a task without a key names its provider with Check off, and a failed Check shows its class in words', async () => {
    render(<IntegrationsPage />);
    const models = within(await screen.findByLabelText('Model per task'));
    // Eight tasks are on DeepInfra, which has no key: each says so, and only Patient chat's Check is on.
    expect(models.getAllByText('Add a DeepInfra key above').length).toBe(8);
    const checks = models.getAllByRole('button', { name: 'Check' }) as HTMLButtonElement[];
    expect(checks.map((b) => b.disabled)).toEqual([false, true, true, true, true, true, true, true, true]);
    expect(models.getByText('Pick a fast model: a caller hears the wait.')).not.toBeNull();
    fireEvent.click(checks[0]!);
    expect(await models.findByText("That model isn't available on this key.")).not.toBeNull();
    expect(requests.filter((r) => r === 'POST /api/integrations/models/check')).toHaveLength(1);
  });
});
