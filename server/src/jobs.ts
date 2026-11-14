// The app's own timed jobs, beside services.ts' createBackgroundJobs (PM consult 50). main.ts starts each right after
// createBackgroundJobs, in this list's order, and on shutdown stops each, awaited, in reverse order before the app
// closes. Tests never start them from here: a test starts the one function it needs.
// This file merges with git's union driver (.gitattributes): add one import line after the last import and one entry
// at the list's end, with a trailing comma; never reorder or reformat it.
import type { AppDeps } from './deps.js';
import { startConsentCheck } from './content/consent.js';
import { startSocialSync } from './social/inbox.js';
import { startPublishTick } from './social/publish.js';
import { startContentAutomations } from './content/automations.js';
import { startVisibilitySync } from './visibility/sync.js';
import { startAdLeads } from './ads/leads.js';
import { startHandoffPush } from './push/handoffs.js';
import { startSurveyJob } from './survey/job.js';

/** A started job. `stop()` clears its timer and waits for a round in flight. */
export interface AppJob {
  stop(): void | Promise<void>;
}

export const APP_JOBS: readonly ((deps: AppDeps) => AppJob)[] = [
  startConsentCheck,
  startSocialSync,
  startPublishTick,
  startContentAutomations,
  startVisibilitySync,
  startAdLeads,
  startHandoffPush,
  startSurveyJob,
];
