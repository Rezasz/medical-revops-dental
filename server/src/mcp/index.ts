import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ErrorCode, McpError, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { McpServerStatus, PropertyTools, ToolDef } from '../contracts.js';
import type { AppDeps } from '../deps.js';
import type { McpServerConfig } from '../env.js';

export const MAX_TOOL_RESULT_CHARS = 8000;
const CONNECT_TIMEOUT_MS = 15_000;

export interface PropertyToolsOptions {
  /** Connection seam for tests; the default opens a Streamable HTTP client with the configured headers. */
  connect?: (cfg: McpServerConfig) => Promise<Client>;
  /** Reconnect delay for the given attempt (0-based). Default: 1 s doubling up to 60 s. */
  backoffMs?: (attempt: number) => number;
}

interface ServerState {
  cfg: McpServerConfig;
  client: Client | null;
  tools: ToolDef[];
  /** prefixed name → the server's own tool name */
  toolNames: Map<string, string>;
  error: string | null;
  attempt: number;
  timer: NodeJS.Timeout | null;
}

async function defaultConnect(cfg: McpServerConfig): Promise<Client> {
  const client = new Client({ name: 'lead-desk', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(cfg.url), { requestInit: { headers: cfg.headers } });
  try {
    await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS });
  } catch (err) {
    await client.close().catch(() => {});
    throw err;
  }
  return client;
}

const defaultBackoff = (attempt: number): number => Math.min(1000 * 2 ** attempt, 60_000);

export function createPropertyTools(deps: AppDeps, opts: PropertyToolsOptions = {}): PropertyTools {
  const connect = opts.connect ?? defaultConnect;
  const backoffMs = opts.backoffMs ?? defaultBackoff;
  const servers = new Map<string, ServerState>();
  // Read once: tools outside the allowlist (e.g. a server's write tools) are never offered or called.
  const allowed = deps.env.MCP_TOOLS ? new Set(deps.env.MCP_TOOLS) : null;
  let stopped = false;

  /** Servers echo request headers in some error bodies; status text goes to the admin UI. */
  function scrub(cfg: McpServerConfig, err: unknown): string {
    let out = err instanceof Error ? err.message : String(err);
    for (const value of Object.values(cfg.headers)) {
      for (const piece of [value, ...value.split(/\s+/)]) if (piece.length >= 6) out = out.split(piece).join('[redacted]');
    }
    return out.slice(0, 300);
  }

  function state(cfg: McpServerConfig): ServerState {
    let s = servers.get(cfg.name);
    if (!s) {
      s = { cfg, client: null, tools: [], toolNames: new Map(), error: null, attempt: 0, timer: null };
      servers.set(cfg.name, s);
    }
    return s;
  }

  function scheduleReconnect(s: ServerState): void {
    if (stopped || s.timer) return;
    const delay = backoffMs(s.attempt);
    s.attempt += 1;
    s.timer = setTimeout(() => {
      s.timer = null;
      void connectServer(s);
    }, delay);
    s.timer.unref();
  }

  /** Forget a dead client and try again later. */
  function drop(s: ServerState, client: Client, reason: string): void {
    if (s.client !== client) return;
    s.client = null;
    s.tools = [];
    s.toolNames = new Map();
    s.error = reason;
    void client.close().catch(() => {});
    scheduleReconnect(s);
  }

  async function connectServer(s: ServerState): Promise<void> {
    if (stopped || s.client) return;
    let client: Client | null = null;
    try {
      client = await connect(s.cfg);
      const tools: ToolDef[] = [];
      const names = new Map<string, string>();
      let cursor: string | undefined;
      do {
        const page = await client.listTools(cursor ? { cursor } : undefined);
        for (const t of page.tools) {
          const name = `${s.cfg.name}__${t.name}`;
          if (allowed && !allowed.has(name)) continue;
          names.set(name, t.name);
          tools.push({ name, description: t.description ?? '', parameters: t.inputSchema as Record<string, unknown> });
        }
        cursor = page.nextCursor;
      } while (cursor);
      if (stopped) {
        await client.close().catch(() => {});
        return;
      }
      const live = client;
      s.client = live;
      s.tools = tools;
      s.toolNames = names;
      s.error = null;
      s.attempt = 0;
      live.onclose = () => drop(s, live, 'connection closed');
      deps.log.info({ server: s.cfg.name, tools: tools.length }, 'mcp server connected');
    } catch (err) {
      await client?.close().catch(() => {});
      s.error = scrub(s.cfg, err);
      deps.log.warn({ server: s.cfg.name, error: s.error }, 'mcp server connect failed');
      scheduleReconnect(s);
    }
  }

  /** Runs a tool on the server that offers it; the raw result and its text blocks joined. */
  async function invoke(name: string, args: unknown, signal?: AbortSignal): Promise<{ result: CallToolResult; text: string }> {
    const s = [...servers.values()].find((x) => x.toolNames.has(name));
    const tool = s?.toolNames.get(name);
    if (!s || !s.client || !tool) throw new Error(`Unknown or unavailable tool ${name}`);
    const client = s.client;
    let result: CallToolResult;
    try {
      result = (await client.callTool(
        { name: tool, arguments: (args ?? {}) as Record<string, unknown> },
        undefined,
        signal ? { signal } : undefined,
      )) as CallToolResult;
    } catch (err) {
      // Protocol-level answers (bad arguments, timeouts) leave the connection alone; anything else
      // means the transport is gone and the next attempt needs a fresh connection.
      const protocolError = err instanceof McpError && err.code !== ErrorCode.ConnectionClosed;
      if (!protocolError && !signal?.aborted) drop(s, client, scrub(s.cfg, err));
      throw new Error(scrub(s.cfg, err));
    }
    const content = Array.isArray(result.content) ? result.content : [];
    const text = content.map((c) => (c.type === 'text' ? c.text : `[${c.type} content omitted]`)).join('\n');
    return { result, text };
  }

  return {
    async start() {
      stopped = false;
      await Promise.all(deps.env.MCP_SERVERS.map((cfg) => connectServer(state(cfg))));
    },

    async stop() {
      stopped = true;
      await Promise.all(
        [...servers.values()].map(async (s) => {
          if (s.timer) clearTimeout(s.timer);
          s.timer = null;
          const client = s.client;
          s.client = null;
          s.tools = [];
          s.toolNames = new Map();
          await client?.close().catch(() => {});
        }),
      );
    },

    list() {
      return [...servers.values()].flatMap((s) => (s.client ? s.tools : []));
    },

    async call(name, args, signal) {
      const { result, text } = await invoke(name, args, signal);
      const out = (text || (result.structuredContent ? JSON.stringify(result.structuredContent) : '')).slice(0, MAX_TOOL_RESULT_CHARS);
      if (result.isError) throw new Error(out || `Tool ${name} failed`);
      return out;
    },

    async callJson(name, args, signal) {
      const { result, text } = await invoke(name, args, signal);
      if (result.isError) throw new Error(text.slice(0, MAX_TOOL_RESULT_CHARS) || `Tool ${name} failed`);
      const data = result.structuredContent;
      if (data) {
        // Servers built on the Python SDK wrap a list (any non-object) answer in {result}.
        const keys = Object.keys(data);
        return keys.length === 1 && keys[0] === 'result' ? data.result : data;
      }
      // A list without structuredContent arrives as one text block per item, so the joined text is not JSON.
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw new Error(`Tool ${name} answered text that is not JSON`);
      }
    },

    status(): McpServerStatus[] {
      return deps.env.MCP_SERVERS.map((cfg) => {
        const s = servers.get(cfg.name);
        return { name: cfg.name, connected: !!s?.client, tool_count: s?.client ? s.tools.length : 0, error: s?.client ? null : (s?.error ?? null) };
      });
    },
  };
}
