import type { MockModule } from './app.js';
import { dentrixModule } from './dentrix/module.js';
import { messagingModule } from './messaging/module.js';
import { eligibilityModule } from './eligibility/module.js';
import { payerModule } from './payer/module.js';
import { referralModule } from './referral/module.js';
import { simModule } from './sim/routes.js';
import { nightModule } from './night/module.js';
import { voiceModule } from './voice/module.js';
import { reviewsModule } from './reviews/module.js';
import { socialModule } from './social/module.js';
import { visibilityModule } from './visibility/module.js';
import { adsModule } from './ads/module.js';

// One module per line, trailing comma; this file merges with git's union driver (.gitattributes), so never reformat it.
export const MOCK_MODULES: readonly MockModule[] = [
  dentrixModule,
  messagingModule,
  eligibilityModule,
  payerModule,
  referralModule,
  simModule,
  nightModule,
  voiceModule,
  reviewsModule,
  socialModule,
  visibilityModule,
  adsModule,
];
