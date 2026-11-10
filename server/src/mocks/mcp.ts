import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, onRequestAsyncHookHandler } from 'fastify';
import { z } from 'zod';
import type { MockContext } from './app.js';

export type MockToolErrorCode = 'not_found' | 'invalid_args' | 'conflict' | 'unavailable';

/** What a mock tool throws to answer with a coded tool error; the caller sees the code and message, never a stack. */
export class MockToolError extends Error {
  readonly code: MockToolErrorCode;
  constructor(code: MockToolErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'MockToolError';
    this.code = code;
  }
}

export interface MockTool {
  name: string;
  description: string;
  input: z.ZodObject;
  handler(args: unknown, ctx: MockContext): unknown | Promise<unknown>;
}

/**
 * Constant-time check of an `Authorization: Bearer <token>` header. Hashing first hides the token's length. The
 * scheme is case-insensitive (RFC 7235); the token is exact.
 */
export function bearerMatches(header: string | undefined, token: string): boolean {
  const match = /^Bearer (.+)$/i.exec(header ?? '');
  const given = createHash('sha256').update(match?.[1] ?? '').digest();
  const wanted = createHash('sha256').update(token).digest();
  // Both digests are always compared, so a missing header takes as long as a wrong one.
  return timingSafeEqual(given, wanted) && match !== null;
}

/**
 * An `onRequest` hook that answers 401 unless the bearer token matches. It runs before Fastify parses the body, so a
 * caller without the token can neither make the mocks parse JSON nor learn whether the body was well formed.
 */
export function bearerGuard(token: string): onRequestAsyncHookHandler {
  return async (req, reply) => {
    if (!bearerMatches(req.headers.authorization, token)) {
      return reply.code(401).header('www-authenticate', 'Bearer').send({ error: 'unauthorized' });
    }
  };
}

function toolError(code: MockToolErrorCode, message: string): CallToolResult {
  const error = { code, message };
  return { isError: true, content: [{ type: 'text', text: JSON.stringify(error) }], structuredContent: error };
}

function toolResult(value: unknown): CallToolResult {
  const text = JSON.stringify(value ?? {});
  const isRecord = typeof value === 'object' && value !== null && !Array.isArray(value);
  return isRecord
    ? { content: [{ type: 'text', text }], structuredContent: value as Record<string, unknown> }
    : { content: [{ type: 'text', text }] };
}

/** Field paths and zod's own wording only: an issue never repeats the value that was sent. */
function describeIssues(error: z.ZodError): string {
  return error.issues.map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message)).join('; ');
}

type RpcId = string | number;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The SDK checks every `tools/call` against its own schema and throws a JSON-RPC error when `arguments` is not an
 * object (`null`, a string, an array). A tool call must answer `invalid_args` as a tool error instead, so those
 * arguments are taken out of the message before the SDK sees it and the call's id is remembered; the handler
 * answers for it.
 */
function takeNonObjectArguments(body: unknown): { body: unknown; refused: Set<RpcId> } {
  const refused = new Set<RpcId>();
  const scan = (message: unknown): unknown => {
    if (!isRecord(message) || message.method !== 'tools/call' || !isRecord(message.params)) return message;
    const args = message.params.arguments;
    if (args === undefined || isRecord(args)) return message;
    if (typeof message.id === 'string' || typeof message.id === 'number') refused.add(message.id);
    return { ...message, params: { ...message.params, arguments: undefined } };
  };
  return { body: Array.isArray(body) ? body.map(scan) : scan(body), refused };
}

/**
 * Mounts a stateless MCP server (Streamable HTTP) at `path` behind a bearer token. Every request gets a fresh
 * server and transport. Arguments are validated by the tool's zod object; a bad call is an `invalid_args` tool
 * error, never a failed request.
 */
export function mountMcpServer(
  app: FastifyInstance,
  ctx: MockContext,
  opts: { path: string; name: string; token: string; tools: readonly MockTool[] },
): void {
  const byName = new Map<string, MockTool>();
  for (const tool of opts.tools) {
    if (byName.has(tool.name)) throw new Error(`mock tool ${tool.name} is defined twice on ${opts.name}`);
    byName.set(tool.name, tool);
  }
  const listed = opts.tools.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: z.toJSONSchema(t.input, { io: 'input' }) as { type: 'object' } & Record<string, unknown>,
  }));

  function buildServer(refused: ReadonlySet<RpcId>): Server {
    const server = new Server({ name: opts.name, version: '1.0.0' }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: listed }));
    server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
      const name = request.params.name;
      const tool = byName.get(name);
      if (!tool) return toolError('not_found', `unknown tool ${name}`);
      if (refused.has(extra.requestId)) {
        ctx.log.debug({ tool: name, code: 'invalid_args' }, 'mock tool refused its arguments');
        return toolError('invalid_args', 'arguments must be an object');
      }
      const parsed = tool.input.safeParse(request.params.arguments ?? {});
      if (!parsed.success) {
        ctx.log.debug({ tool: name, code: 'invalid_args' }, 'mock tool refused its arguments');
        return toolError('invalid_args', describeIssues(parsed.error));
      }
      try {
        return toolResult(await tool.handler(parsed.data, ctx));
      } catch (err) {
        if (err instanceof MockToolError) {
          ctx.log.debug({ tool: name, code: err.code }, 'mock tool error');
          return toolError(err.code, err.message);
        }
        // Class name only: a message could carry patient details.
        ctx.log.error({ tool: name, errClass: err instanceof Error ? err.constructor.name : typeof err }, 'mock tool failed');
        return toolError('unavailable', 'the mock failed to answer');
      }
    });
    return server;
  }

  // Its own scope: the token check is an onRequest hook, so it runs before the body is parsed and covers only these routes.
  void app.register(async (scope) => {
    scope.addHook('onRequest', bearerGuard(opts.token));

    scope.post(opts.path, async (req, reply) => {
      const { body, refused } = takeNonObjectArguments(req.body);
      const server = buildServer(refused);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      reply.hijack();
      reply.raw.on('close', () => {
        void transport.close();
        void server.close();
      });
      try {
        await server.connect(transport);
        await transport.handleRequest(req.raw, reply.raw, body);
      } catch (err) {
        ctx.log.error({ path: opts.path, errClass: err instanceof Error ? err.constructor.name : typeof err }, 'mcp request failed');
        if (!reply.raw.headersSent) {
          reply.raw.writeHead(500, { 'content-type': 'application/json' });
          reply.raw.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32603, message: 'internal error' }, id: null }));
        }
      }
    });

    // Stateless: there is no session to stream to or to end.
    scope.route({
      method: ['GET', 'DELETE'],
      url: opts.path,
      handler: async (_req, reply) =>
        reply
          .code(405)
          .header('allow', 'POST')
          .send({ jsonrpc: '2.0', error: { code: -32000, message: 'method not allowed' }, id: null }),
    });
  });
}
