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

export interface SetupApi {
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
] as const satisfies readonly (keyof SetupApi)[];
