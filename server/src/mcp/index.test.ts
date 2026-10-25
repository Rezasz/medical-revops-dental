import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { makeDeps, testEnv, type TmpDb } from '../../test/helpers.js';
import type { McpServerConfig } from '../env.js';
import { createPropertyTools } from './index.js';

// The servers here are real MCP servers from the SDK, talking over the SDK's in-memory transport
// (and one real localhost Streamable HTTP server for the header check).

function propertyServer(opts: { onSearch?: (q: string) => string } = {}): McpServer {
  const server = new McpServer({ name: 'props', version: '1.0.0' });
  server.registerTool(
    'search_listings',
    { description: 'Search listings', inputSchema: { query: z.string() } },
    async ({ query }) => ({ content: [{ type: 'text' as const, text: opts.onSearch ? opts.onSearch(query) : `found ${query}` }] }),
  );
  server.registerTool('broken', { description: 'Always fails' }, async () => ({
    isError: true,
    content: [{ type: 'text' as const, text: 'upstream exploded' }],
  }));
  return server;
}

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../test/fixtures/inventory/${name}`, import.meta.url), 'utf8'));

/** Answers like the real inventory server (LD-23, captured): structuredContent beside the text blocks. */
function inventoryServer(): McpServer {
  const server = new McpServer({ name: 'inventory', version: '1.0.0' });
  const rows = z.array(z.record(z.string(), z.unknown()));
  const all = fixture('search_all.json') as { total: number; items: Record<string, unknown>[] };
  server.registerTool(
    'search_listings',
    { description: 'Search listings', inputSchema: { limit: z.number().optional() }, outputSchema: { total: z.number(), items: rows } },
    async ({ limit }) => {
      // 50 rows, well past the 8000-character cap call() applies for the AI.
      const items = Array.from({ length: limit ?? 20 }, (_, i) => ({ ...all.items[i % all.items.length]!, id: `row-${i}` }));
      const out = { total: 106, items };
      return { content: [{ type: 'text' as const, text: JSON.stringify(out, null, 2) }], structuredContent: out };
    },
  );
  const raw = fixture('summary_community.raw.json') as { content: string[]; structuredContent: { result: Record<string, unknown>[] } };
  server.registerTool('market_summary', { description: 'Summary', outputSchema: { result: rows } }, async () => ({
    content: raw.content.map((text) => ({ type: 'text' as const, text })),
    structuredContent: raw.structuredContent,
  }));
  server.registerTool('plain_json', { description: 'Text only' }, async () => ({ content: [{ type: 'text' as const, text: '{"total":0,"items":[]}' }] }));
  server.registerTool('plain_text', { description: 'Not JSON' }, async () => ({ content: [{ type: 'text' as const, text: 'found nothing' }] }));
  const bad = fixture('search_bad_sort.raw.json') as { content: string[] };
  server.registerTool('bad_sort', { description: 'Fails' }, async () => ({
    isError: true,
    content: bad.content.map((text) => ({ type: 'text' as const, text })),
  }));
  return server;
}

interface Linked {
  server: McpServer;
  /** closes the server side, like a dropped connection */
  drop(): Promise<void>;
}

/** A connect() seam backed by in-memory MCP servers; `plan` decides each attempt. */
function memoryConnect(plan: (cfg: McpServerConfig, attempt: number) => McpServer | Error) {
  const attempts = new Map<string, number>();
  const linked: Linked[] = [];
  const connect = async (cfg: McpServerConfig): Promise<Client> => {
    const n = attempts.get(cfg.name) ?? 0;
    attempts.set(cfg.name, n + 1);
    const made = plan(cfg, n);
    if (made instanceof Error) throw made;
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await made.connect(serverSide);
    const client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(clientSide);
    linked.push({ server: made, drop: () => serverSide.close() });
    return client;
  };
  return { connect, attempts, linked };
}

const cfg = (name: string, headers: Record<string, string> = {}): McpServerConfig => ({ name, url: `http://127.0.0.1:1/${name}`, headers });

let tmp: TmpDb | undefined;
let http: Server | undefined;
afterEach(async () => {
  tmp?.cleanup();
  tmp = undefined;
  await new Promise<void>((r) => (http ? http.close(() => r()) : r()));
  http = undefined;
});

function setup(servers: McpServerConfig[], plan: Parameters<typeof memoryConnect>[0], backoff = () => 5) {
  const made = makeDeps({ env: testEnv({ MCP_SERVERS: servers }) });
  tmp = made.tmp;
  const mc = memoryConnect(plan);
  const tools = createPropertyTools(made.deps, { connect: mc.connect, backoffMs: backoff });
  return { tools, ...mc };
}

async function until(cond: () => boolean, ms = 2000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('condition not met in time');
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe('createPropertyTools', () => {
  it('names tools {server}__{tool} across servers and reports status', async () => {
    const t = setup([cfg('alpha'), cfg('beta')], () => propertyServer());
    await t.tools.start();
    const names = t.tools.list().map((x) => x.name).sort();
    expect(names).toEqual(['alpha__broken', 'alpha__search_listings', 'beta__broken', 'beta__search_listings']);
    const def = t.tools.list().find((x) => x.name === 'alpha__search_listings')!;
    expect(def.description).toBe('Search listings');
    expect(def.parameters).toMatchObject({ type: 'object', properties: { query: { type: 'string' } } });
    expect(t.tools.status()).toEqual([
      { name: 'alpha', connected: true, tool_count: 2, error: null },
      { name: 'beta', connected: true, tool_count: 2, error: null },
    ]);
    expect(await t.tools.call('beta__search_listings', { query: 'marina' })).toBe('found marina');
    await t.tools.stop();
  });

  it('with MCP_TOOLS set, offers and runs only the listed tools', async () => {
    const made = makeDeps({ env: testEnv({ MCP_SERVERS: [cfg('alpha')], MCP_TOOLS: ['alpha__search_listings'] }) });
    tmp = made.tmp;
    const tools = createPropertyTools(made.deps, { connect: memoryConnect(() => propertyServer()).connect });
    await tools.start();
    expect(tools.list().map((x) => x.name)).toEqual(['alpha__search_listings']);
    expect(tools.status()).toEqual([{ name: 'alpha', connected: true, tool_count: 1, error: null }]);
    expect(await tools.call('alpha__search_listings', { query: 'marina' })).toBe('found marina');
    // A prompt-injected call to a tool outside the list never reaches the server.
    await expect(tools.call('alpha__broken', {})).rejects.toThrow(/Unknown or unavailable tool/);
    await tools.stop();
  });

  it('truncates each result to 8000 characters', async () => {
    const t = setup([cfg('alpha')], () => propertyServer({ onSearch: () => 'x'.repeat(20_000) }));
    await t.tools.start();
    const out = await t.tools.call('alpha__search_listings', { query: 'q' });
    expect(out).toHaveLength(8000);
    await t.tools.stop();
  });

  it('throws when the tool reports an error or the name is unknown', async () => {
    const t = setup([cfg('alpha')], () => propertyServer());
    await t.tools.start();
    await expect(t.tools.call('alpha__broken', {})).rejects.toThrow('upstream exploded');
    await expect(t.tools.call('alpha__nope', {})).rejects.toThrow(/Unknown or unavailable tool/);
    // A tool-level error is not a dropped connection.
    expect(t.tools.status()[0]?.connected).toBe(true);
    await t.tools.stop();
  });

  it('callJson returns structuredContent whole, unwrapping a list from {result}', async () => {
    const t = setup([cfg('inventory')], () => inventoryServer());
    await t.tools.start();
    const page = (await t.tools.callJson('inventory__search_listings', { limit: 50 })) as { total: number; items: { id: string }[] };
    expect(page.total).toBe(106);
    expect(page.items).toHaveLength(50);
    expect(page.items[49]!.id).toBe('row-49');
    expect(JSON.stringify(page).length).toBeGreaterThan(8000);
    const summary = await t.tools.callJson('inventory__market_summary', {});
    expect(summary).toEqual((fixture('summary_community.json') as { result: unknown }).result);
    // Why call() is not enough for a list: the server sends one text block per row.
    const joined = await t.tools.call('inventory__market_summary', {});
    expect(joined).toContain('Downtown Dubai');
    expect(() => JSON.parse(joined)).toThrow();
    await t.tools.stop();
  });

  it('callJson parses a text-only JSON answer and throws on text that is not JSON or on a tool error', async () => {
    const t = setup([cfg('inventory')], () => inventoryServer());
    await t.tools.start();
    expect(await t.tools.callJson('inventory__plain_json', {})).toEqual({ total: 0, items: [] });
    await expect(t.tools.callJson('inventory__plain_text', {})).rejects.toThrow(/not JSON/);
    await expect(t.tools.callJson('inventory__bad_sort', {})).rejects.toThrow(/sort must be one of/);
    await expect(t.tools.callJson('inventory__nope', {})).rejects.toThrow(/Unknown or unavailable tool/);
    await t.tools.stop();
  });

  it('keeps going when one server is down, and connects it later with backoff', async () => {
    const t = setup([cfg('alpha'), cfg('beta')], (c, attempt) =>
      c.name === 'beta' && attempt < 2 ? new Error('connect refused') : propertyServer(),
    );
    await t.tools.start();
    expect(t.tools.status()).toEqual([
      { name: 'alpha', connected: true, tool_count: 2, error: null },
      { name: 'beta', connected: false, tool_count: 0, error: 'connect refused' },
    ]);
    expect(t.tools.list().map((x) => x.name)).not.toContain('beta__search_listings');
    await until(() => t.tools.status()[1]?.connected === true);
    expect(t.attempts.get('beta')).toBe(3);
    expect(t.tools.list().map((x) => x.name)).toContain('beta__search_listings');
    await t.tools.stop();
  });

  it('reconnects when a server drops', async () => {
    const t = setup([cfg('alpha')], () => propertyServer());
    await t.tools.start();
    await t.linked[0]!.drop();
    await until(() => t.attempts.get('alpha') === 2 && t.tools.status()[0]?.connected === true);
    expect(await t.tools.call('alpha__search_listings', { query: 'again' })).toBe('found again');
    await t.tools.stop();
  });

  it('status errors never contain header values', async () => {
    const secret = 'Bearer super-secret-token-123';
    const t = setup([cfg('alpha', { authorization: secret })], () => new Error(`HTTP 401 for header ${secret}, token super-secret-token-123`));
    await t.tools.start();
    const status = t.tools.status()[0]!;
    expect(status.connected).toBe(false);
    expect(status.error).toContain('[redacted]');
    expect(status.error).not.toContain('super-secret-token-123');
    await t.tools.stop();
  });

  it('stop closes connections and stops reconnecting', async () => {
    const t = setup([cfg('alpha')], () => propertyServer());
    await t.tools.start();
    await t.tools.stop();
    await new Promise((r) => setTimeout(r, 40));
    expect(t.attempts.get('alpha')).toBe(1);
    expect(t.tools.status()[0]).toMatchObject({ connected: false, tool_count: 0 });
    expect(t.tools.list()).toEqual([]);
  });

  it('default transport sends the configured headers over Streamable HTTP', async () => {
    const seen: (string | string[] | undefined)[] = [];
    http = createServer((req, res) => {
      seen.push(req.headers['x-api-key']);
      const server = propertyServer();
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on('close', () => void transport.close());
      void server.connect(transport).then(() => transport.handleRequest(req, res));
    });
    await new Promise<void>((r) => http!.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;
    const made = makeDeps({ env: testEnv({ MCP_SERVERS: [{ name: 'web', url, headers: { 'x-api-key': 'k-123' } }] }) });
    tmp = made.tmp;
    const tools = createPropertyTools(made.deps);
    await tools.start();
    expect(tools.status()).toEqual([{ name: 'web', connected: true, tool_count: 2, error: null }]);
    expect(await tools.call('web__search_listings', { query: 'palm' })).toBe('found palm');
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((h) => h === 'k-123')).toBe(true);
    await tools.stop();
  });
});
