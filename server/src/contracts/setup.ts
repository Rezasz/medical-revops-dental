// The assistant's setup screen and its setup score (spec §6.6 "Setup", §6.11 Settings; plan FD-40). Reads: any signed-in
// user. Writes: admins. A route's errors name fields only, never a value.

import type { AssistantSettings } from './assistant.js';
import type { PracticeProfile } from './practice.js';

/** `languages` changes only through FD-43's language gate. */
export type PersonaInput = Omit<AssistantSettings, 'languages'>;

/** The persona's limits: the server's strict body and the page's own checks both read these. */
export const PERSONA_LIMITS = {
  name: 80,
  job: 200,
  guidelines: 8,
  guideline: 200,
  human_name: 60,
  text: 320,
  chat: 200,
  after_hours: 320,
} as const;

/** The two patient-facing greetings that must say what the sender is (spec §11), case-folded. */
export const DISCLOSURE_PHRASE = 'virtual assistant';

export interface SetupCheckView {
  id: string;
  label: string;
  done: boolean;
  /** counts, keys and names only: never a setting's value */
  detail: string;
  weight: number;
  /** null: nothing in the app fixes it yet */
  fix: { path: string; label: string } | null;
}

export interface SetupScore {
  score: number;
  max: 100;
  checks: SetupCheckView[];
}

// ───────────── the setup checklist (FD-81) ─────────────

export type ChecklistStepId = 'channels' | 'teach' | 'scenarios' | 'route' | 'reach' | 'prove';

/** FD-82's articles name these; a test keeps the list equal to the server's CHECKLIST_ITEMS, in order. */
export const CHECKLIST_ITEM_IDS = [
  'webchat',
  'sms',
  'voice',
  'email',
  'whatsapp',
  'practice',
  'persona',
  'greetings',
  'guardrails',
  'knowledge',
  'dentrix',
  'systems',
  'scenarios',
  'playground',
  'teams',
  'promises',
  'callbacks',
  'recall',
  'bubble',
  'reviews',
  'prove',
] as const;
export type ChecklistItemId = (typeof CHECKLIST_ITEM_IDS)[number];

export interface ChecklistItemView {
  id: string;
  label: string;
  done: boolean;
  /** counts, keys and names of providers or teams only: never a setting's value */
  detail: string;
  /** an optional item never counts, done or not */
  optional: boolean;
  badge: 'no_baa' | null;
  fix: { path: string; label: string } | null;
}

export interface ChecklistStepView {
  id: ChecklistStepId;
  /** 1 to 6 */
  n: number;
  title: string;
  blurb: string;
  items: ChecklistItemView[];
  /** counted items done / counted items */
  done: number;
  total: number;
}

export interface SetupChecklist {
  steps: ChecklistStepView[];
  done: number;
  total: number;
  /** the first counted item not done, in step order; null when all are */
  next: { id: string; label: string; fix: { path: string; label: string } | null } | null;
}

export interface ChecklistApi {
  /** admins only */
  'GET /api/setup/checklist': { res: SetupChecklist };
}

export interface SetupApi extends ChecklistApi {
  'GET /api/assistant/settings': { res: { settings: AssistantSettings } };
  'PUT /api/assistant/settings': { body: PersonaInput; res: { settings: AssistantSettings } };
  'GET /api/practice/profile': { res: { profile: PracticeProfile } };
  'PUT /api/practice/profile': { body: PracticeProfile; res: { profile: PracticeProfile } };
  'GET /api/assistant/setup-score': { res: SetupScore };
}

export const SETUP_ROUTES = [
  'GET /api/assistant/settings',
  'PUT /api/assistant/settings',
  'GET /api/practice/profile',
  'PUT /api/practice/profile',
  'GET /api/assistant/setup-score',
  'GET /api/setup/checklist',
] as const satisfies readonly (keyof SetupApi)[];
