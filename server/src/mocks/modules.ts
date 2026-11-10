import type { MockModule } from './app.js';
import { dentrixModule } from './dentrix/module.js';
import { messagingModule } from './messaging/module.js';

// One module per line, trailing comma; this file merges with git's union driver (.gitattributes), so never reformat it.
export const MOCK_MODULES: readonly MockModule[] = [
  dentrixModule,
  messagingModule,
];
