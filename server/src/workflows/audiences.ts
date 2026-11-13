// The code-defined audiences (spec §6.5): one entry per line, merged with git's union driver. FD-47, FD-49, FD-50,
// FD-61 and FD-71 add theirs; tests reach their own through a parameter whose default is this list.

import { dormant } from './audiences/dormant.js';
import { leadNotBooked } from './audiences/leadNotBooked.js';
import { noShow } from './audiences/noShow.js';
import { balanceAging } from './audiences/balanceAging.js';
import { recallDue } from './audiences/recallDue.js';
import { treatmentUnscheduled } from './audiences/treatmentUnscheduled.js';
import { visitCompletedAudience } from '../reputation/requests.js';
import type { AudienceDef } from './types.js';

export const AUDIENCES: readonly AudienceDef[] = [
  recallDue,
  dormant,
  noShow,
  leadNotBooked,
  balanceAging,
  treatmentUnscheduled,
  visitCompletedAudience,
];
