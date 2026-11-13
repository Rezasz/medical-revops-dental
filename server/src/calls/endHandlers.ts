// The hooks a call's end runs, in order, after its record is written (FD-64). One entry per line; git merges this file
// with the union driver. FD-66 adds its line.
import { workflowCallEnded } from '../workflows/call.js';
import type { CallEndHandler } from './finish.js';

export const CALL_END_HANDLERS: readonly CallEndHandler[] = [
  workflowCallEnded,
];
