/** Helpers for running an MCP tool by hand: the tool's JSON Schema in, editable JSON arguments out. */

interface PropSchema {
  type?: string | string[];
  description?: string;
  enum?: unknown[];
}

export interface SchemaParam {
  name: string;
  type: string;
  required: boolean;
  description: string;
}

function properties(schema: Record<string, unknown>): [string, PropSchema][] {
  const props = schema.properties;
  if (!props || typeof props !== 'object' || Array.isArray(props)) return [];
  return Object.entries(props as Record<string, unknown>).map(([k, v]) => [k, v && typeof v === 'object' ? (v as PropSchema) : {}]);
}

function requiredNames(schema: Record<string, unknown>): string[] {
  return Array.isArray(schema.required) ? schema.required.filter((r): r is string => typeof r === 'string') : [];
}

function typeOf(p: PropSchema): string {
  return Array.isArray(p.type) ? (p.type.find((t) => t !== 'null') ?? '') : (p.type ?? '');
}

function blank(p: PropSchema): unknown {
  if (p.enum && p.enum.length > 0) return p.enum[0];
  switch (typeOf(p)) {
    case 'number':
    case 'integer':
      return 0;
    case 'boolean':
      return false;
    case 'array':
      return [];
    case 'object':
      return {};
    default:
      return '';
  }
}

/** Required fields only: optional ones sent blank would act as filters and change the answer. */
export function argsTemplate(schema: Record<string, unknown>): string {
  const required = new Set(requiredNames(schema));
  const out: Record<string, unknown> = {};
  for (const [name, p] of properties(schema)) if (required.has(name)) out[name] = blank(p);
  return Object.keys(out).length === 0 ? '{}' : JSON.stringify(out, null, 2);
}

export function schemaParams(schema: Record<string, unknown>): SchemaParam[] {
  const required = new Set(requiredNames(schema));
  return properties(schema).map(([name, p]) => ({
    name,
    type: p.enum && p.enum.length > 0 ? p.enum.map(String).join(' | ') : typeOf(p),
    required: required.has(name),
    description: p.description ?? '',
  }));
}

export function parseArgs(text: string): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  if (!text.trim()) return { ok: true, value: {} };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (err) {
    return { ok: false, error: `Not valid JSON: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, error: 'Arguments must be a JSON object, like {"area": "Dubai Marina"}' };
  return { ok: true, value: value as Record<string, unknown> };
}

export function prettyResult(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}
