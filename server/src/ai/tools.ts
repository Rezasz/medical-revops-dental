import type { Category, LeadStatus, Playbook, ToolDef } from '../contracts.js';
import { missingRequired, typeLines, type LeadTypeChoice } from './prompt.js';

export const LOCAL_TOOL_NAMES = ['set_category', 'save_fields', 'mark_qualified', 'handover_to_admin'] as const;
export type LocalToolName = (typeof LOCAL_TOOL_NAMES)[number];

export function isLocalTool(name: string): name is LocalToolName {
  return (LOCAL_TOOL_NAMES as readonly string[]).includes(name);
}

/** Once a lead reached any of these, mark_qualified must not run the handover again. */
const QUALIFIED_OR_LATER: readonly LeadStatus[] = ['qualified', 'needs_agent', 'handed_over', 'contacted', 'viewing', 'won', 'lost'];

export interface ToolState {
  category: Category | null;
  collected: Record<string, string>;
  status: LeadStatus;
}

/** Where local tools take effect: the database for real turns, memory for the test chat. */
export interface ToolHost {
  state(): ToolState;
  playbook(category: Category): Playbook | null;
  /** the active lead types: the only ones set_category accepts */
  types(): LeadTypeChoice[];
  setCategory(category: Category): void;
  saveFields(fields: Record<string, string>): void;
  /** Called only after validation passed; returns the tool result for the model. */
  qualify(summary: string): Promise<string>;
  handover(reason: string): Promise<string>;
}

function setCategoryDef(types: LeadTypeChoice[]): ToolDef {
  return {
    name: 'set_category',
    description: `Set what the lead wants. The lead types:\n${typeLines(types)}`,
    parameters: {
      type: 'object',
      properties: { category: { type: 'string', enum: types.map((t) => t.category) } },
      required: ['category'],
    },
  };
}

const HANDOVER: ToolDef = {
  name: 'handover_to_admin',
  description: 'Hand the conversation to a human colleague: complaints, price negotiation, or anything outside the playbook.',
  parameters: {
    type: 'object',
    properties: { reason: { type: 'string', description: 'Short reason for the colleague.' } },
    required: ['reason'],
  },
};

export function localToolDefs(playbook: Playbook | null, types: LeadTypeChoice[]): ToolDef[] {
  const SET_CATEGORY = setCategoryDef(types);
  if (!playbook) return [SET_CATEGORY, HANDOVER];
  const keys = playbook.fields.map((f) => f.key).join(', ');
  return [
    SET_CATEGORY,
    {
      name: 'save_fields',
      description: `Save what the lead told you. Allowed keys: ${keys}. Values are short text.`,
      parameters: {
        type: 'object',
        properties: { fields: { type: 'object', additionalProperties: { type: 'string' } } },
        required: ['fields'],
      },
    },
    {
      name: 'mark_qualified',
      description: 'Call when every required field is collected. Refuses with the missing keys otherwise.',
      parameters: {
        type: 'object',
        properties: { summary: { type: 'string', description: 'Two or three lines for the agent who takes over.' } },
        required: ['summary'],
      },
    },
    HANDOVER,
  ];
}

function obj(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function text(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

/** Validates and runs one local tool. Bad input becomes an "error: …" result the model can correct. */
export async function runLocalTool(name: LocalToolName, rawArgs: unknown, host: ToolHost): Promise<string> {
  const args = obj(rawArgs) ?? {};
  const st = host.state();

  if (name === 'set_category') {
    const c = text(args.category);
    const keys = host.types().map((t) => t.category);
    if (!keys.includes(c)) return `error: category must be one of ${keys.join(', ')}`;
    if (!host.playbook(c)) return `error: no playbook for ${c}`;
    host.setCategory(c);
    return `ok: category set to ${c}`;
  }

  if (name === 'handover_to_admin') {
    return host.handover(text(args.reason).slice(0, 200) || 'no reason given');
  }

  const playbook = st.category ? host.playbook(st.category) : null;
  if (!playbook) return 'error: call set_category first';

  if (name === 'save_fields') {
    const fields = obj(args.fields);
    if (!fields) return 'error: fields must be an object of key: text';
    const allowed = new Set(playbook.fields.map((f) => f.key));
    const save: Record<string, string> = {};
    const unknown: string[] = [];
    const invalid: string[] = [];
    for (const [k, v] of Object.entries(fields)) {
      if (!allowed.has(k)) unknown.push(k);
      else if (typeof v === 'string' || typeof v === 'number') {
        const value = String(v).trim().slice(0, 500);
        if (value) save[k] = value;
      } else invalid.push(k);
    }
    const parts = [
      ...(Object.keys(save).length ? [`saved: ${Object.keys(save).join(', ')}`] : []),
      ...(unknown.length ? [`refused unknown keys: ${unknown.join(', ')} (allowed: ${[...allowed].join(', ')})`] : []),
      ...(invalid.length ? [`refused invalid values: ${invalid.join(', ')}`] : []),
    ];
    if (!Object.keys(save).length) return `error: nothing saved${parts.length ? `; ${parts.join('; ')}` : ''}`;
    host.saveFields(save);
    return `ok: ${parts.join('; ')}`;
  }

  // mark_qualified
  if (QUALIFIED_OR_LATER.includes(st.status)) return 'error: already qualified';
  const missing = missingRequired(playbook, st.collected);
  if (missing.length) return `missing: ${missing.join(', ')}`;
  const summary = text(args.summary).slice(0, 2000);
  if (!summary) return 'error: summary is required';
  return host.qualify(summary);
}

export interface MemoryHost extends ToolHost {
  qualified: boolean;
  summary: string | null;
  handedOver: string | null;
}

/** The test chat's host: every local tool acts on an in-memory copy only. */
export function createMemoryHost(
  init: ToolState & { playbookFor: (c: Category) => Playbook | null; types: LeadTypeChoice[] },
): MemoryHost {
  const state: ToolState = { category: init.category, collected: { ...init.collected }, status: init.status };
  const host: MemoryHost = {
    qualified: false,
    summary: null,
    handedOver: null,
    state: () => ({ ...state, collected: { ...state.collected } }),
    playbook: init.playbookFor,
    types: () => init.types,
    setCategory(c) {
      state.category = c;
    },
    saveFields(fields) {
      state.collected = { ...state.collected, ...fields };
    },
    async qualify(summary) {
      host.qualified = true;
      host.summary = summary;
      state.status = 'qualified';
      return 'ok: qualified (test chat: no handover was run)';
    },
    async handover(reason) {
      host.handedOver = reason;
      return 'ok: handed to a colleague (test chat: no alert was sent)';
    },
  };
  return host;
}
