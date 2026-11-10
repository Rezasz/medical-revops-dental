// The contract check behind an MCP connector's Test (spec §6.2): does the server offer every tool the role's contract
// names, each taking the contract's required inputs. Pure: the tester (registry.ts) lists the tools, this compares.

import { z } from 'zod';
import { roleContract, type ConnectorRole } from './roles.js';

export interface ContractCheck {
  available: number;
  total: number;
  /** contract tools the server does not list, in contract order */
  missing: string[];
  /** contract tools the server lists without one of the contract's required inputs, in contract order */
  mismatched: string[];
}

const requiredCache = new WeakMap<z.ZodObject, readonly string[]>();

/** The input properties a caller must send, as the contract's input JSON schema states them. */
function requiredOf(input: z.ZodObject): readonly string[] {
  let required = requiredCache.get(input);
  if (!required) {
    const schema = z.toJSONSchema(input, { io: 'input' }) as { required?: unknown };
    required = Array.isArray(schema.required) ? schema.required.filter((p): p is string => typeof p === 'string') : [];
    requiredCache.set(input, required);
  }
  return required;
}

/** The server's own property names of a listed input schema; none when it is not an object with properties. */
function propertiesOf(inputSchema: unknown): Set<string> {
  if (typeof inputSchema !== 'object' || inputSchema === null) return new Set();
  const properties: unknown = (inputSchema as { properties?: unknown }).properties;
  if (typeof properties !== 'object' || properties === null) return new Set();
  return new Set(Object.keys(properties));
}

export function checkContract(role: ConnectorRole, serverTools: readonly { name: string; inputSchema: unknown }[]): ContractCheck {
  const listed = new Map(serverTools.map((t) => [t.name, t.inputSchema]));
  const tools = Object.entries(roleContract(role).tools);
  const missing: string[] = [];
  const mismatched: string[] = [];
  for (const [name, tool] of tools) {
    if (!listed.has(name)) missing.push(name);
    else {
      const properties = propertiesOf(listed.get(name));
      if (!requiredOf(tool.input).every((p) => properties.has(p))) mismatched.push(name);
    }
  }
  return { available: tools.length - missing.length - mismatched.length, total: tools.length, missing, mismatched };
}

/** "11 of 11 actions available", or "9 of 11 actions available; missing: a, b; mismatched: c". Tool names and counts only. */
export function checkSummary(c: ContractCheck): string {
  const parts = [`${c.available} of ${c.total} actions available`];
  if (c.missing.length > 0) parts.push(`missing: ${c.missing.join(', ')}`);
  if (c.mismatched.length > 0) parts.push(`mismatched: ${c.mismatched.join(', ')}`);
  return parts.join('; ');
}
