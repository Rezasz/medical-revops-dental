// The Integrations screen's pure parts (FD-83): the words a failure shows, each task's label, which rows sit in which
// category, and how a row, a secret and a tool read. A failure is shown only as its class in words: a provider's
// message may quote a key or a model back, so it never reaches the screen.

import type {
  CatalogProvider,
  CheckResult,
  ConnectorStatus,
  IntegrationCatalog,
  IntegrationCategory,
  IntegrationSecretView,
  IntegrationView,
  ModelsView,
  ModelTask,
  ToolRow,
} from '@contracts';
import { PRACTICE_TIME_ZONE } from '@contracts';
import type { Tone } from '../../lib/format';

/** A failed Test's or Check's class, in words (the plan's table, PM consult 59). contract_incomplete shows the summary. */
const ERROR_WORDS: Readonly<Record<string, string>> = {
  unauthorized: 'The provider refused the key.',
  model_not_found: "That model isn't available on this key.",
  bad_request: 'The provider refused the request. Check the model name.',
  rate_limited: 'The provider is limiting requests. Try again in a minute.',
  timeout: "The provider didn't answer in time. Try again.",
  unavailable: "Couldn't reach the provider. Try again later.",
  NoModelKeyError: 'No key is set for this provider. Add one above.',
  blocked: "That address isn't allowed.",
  SecretOpenError: "Can't read the saved key — set it again.",
};

const FALLBACK = 'The test failed.';

export function errorLabel(cls: string | null | undefined, summary?: string | null): string {
  if (cls === 'contract_incomplete') return summary || FALLBACK;
  // Own keys only: a class such as "constructor" must not read a prototype's member.
  return cls && Object.hasOwn(ERROR_WORDS, cls) ? ERROR_WORDS[cls]! : FALLBACK;
}

/** A refused Check, Test or Sync request (the route's error code): the class's words, or a busy or oversized connector's. */
export function refusalLabel(code: string): string {
  if (code === 'busy') return 'A test or sync of this connector is running. Try again shortly.';
  if (code === 'too_many_tools') return 'The server lists more than 200 tools.';
  return errorLabel(code);
}

export function checkLine(r: CheckResult): { ok: boolean; text: string } {
  return r.ok ? { ok: true, text: `Answered in ${r.latency_ms} ms` } : { ok: false, text: errorLabel(r.error) };
}

const TASK_LABELS: Readonly<Record<ModelTask, string>> = {
  patient_chat: 'Patient chat',
  voice_chat: 'Phone calls',
  classify: 'Sorting messages',
  drafting: 'Drafting',
  copilot: '⌘K assistant',
  transcription: 'Voice notes',
  review_reply: 'Review replies',
  content_generate: 'Content',
  content_series: 'Content series',
};

export function taskLabel(task: ModelTask): string {
  return TASK_LABELS[task];
}

/** The helper text under a task's row. */
export const TASK_HINTS: Partial<Record<ModelTask, string>> = {
  voice_chat: 'Pick a fast model: a caller hears the wait.',
};

/** Why a task's Check is off: its provider has no enabled key. Null when it is ready. */
export function modelBlock(task: ModelTask, view: ModelsView): string | null {
  if (view.ready[task]) return null;
  const provider = view.choices[task].provider;
  const label = view.providers.find((p) => p.provider === provider)?.label ?? provider;
  return `Add a ${label} key above`;
}

/** A model name the server takes: 1–120 characters of letters, digits and . _ : / - */
export function validModelName(model: string): boolean {
  return /^[A-Za-z0-9._:/-]{1,120}$/.test(model);
}

export interface CategoryView {
  key: IntegrationCategory;
  label: string;
  providers: CatalogProvider[];
  /** the category's integrations, in the catalog's order; an id the list no longer has is left out */
  rows: IntegrationView[];
  roles: (ConnectorStatus & { category: IntegrationCategory })[];
}

export function categoryRows(catalog: IntegrationCatalog, integrations: IntegrationView[]): CategoryView[] {
  const byId = new Map(integrations.map((v) => [v.id, v]));
  return catalog.categories.map((c) => ({
    key: c.key,
    label: c.label,
    providers: c.providers,
    rows: c.rows.flatMap((id) => {
      const v = byId.get(id);
      return v ? [v] : [];
    }),
    roles: catalog.roles.filter((r) => r.category === c.key),
  }));
}

/** A row's status pill: untested is muted, ok shows the summary, an error its class in words. */
export function statusOf(v: IntegrationView): { tone: Tone; label: string } {
  if (v.status === 'ok') return { tone: 'green', label: v.last_test_summary || 'Working' };
  if (v.status === 'error') return { tone: 'orange', label: errorLabel(v.last_error_class, v.last_test_summary) };
  return { tone: 'muted', label: 'Not tested' };
}

/** "14 Nov 2026", in practice time. */
function dateOf(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', { timeZone: PRACTICE_TIME_ZONE, day: 'numeric', month: 'short', year: 'numeric' });
}

export function secretLine(s: IntegrationSecretView): string {
  if (!s.set) return 'Not set';
  return s.updated_at ? `Set · updated ${dateOf(s.updated_at)}` : 'Set';
}

/** Why a tool row is greyed or flagged; null for a listed contract tool that fits. */
export function toolNote(r: ToolRow): string | null {
  if (!r.in_contract) return 'Not used by Medical RevOps';
  if (!r.listed) return 'Not listed by the server';
  if (!r.schema_ok) return "Its inputs don't match the contract";
  return null;
}

/** The WhatsApp badge's words; warning-toned in fictional mode, danger-toned in any other. */
export const NO_BAA = 'No BAA — not for real patients';
export function badgeTone(dataMode: string): Tone {
  return dataMode === 'fictional' ? 'gold' : 'red';
}

/** The read-tool panel's arguments: a JSON object of at most 4 KB, or the reason it is not one. */
export const MAX_ARGS_BYTES = 4096;
export function parseArgs(text: string): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  if (new TextEncoder().encode(text).length > MAX_ARGS_BYTES) return { ok: false, error: 'At most 4 KB of arguments.' };
  let value: unknown;
  try {
    value = JSON.parse(text.trim() === '' ? '{}' : text);
  } catch {
    return { ok: false, error: 'The arguments are not valid JSON.' };
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return { ok: false, error: 'The arguments must be a JSON object.' };
  return { ok: true, value: value as Record<string, unknown> };
}
