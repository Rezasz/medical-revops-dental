import { callsPart } from './calls.js';
import { episodesPart } from './episodes.js';
import { fillsPart } from './fills.js';
import type { HistoryPart } from './types.js';
import { workflowsPart } from './workflows.js';

// The parts that plan a day, in the order their actions are merged (conversations, calls, workflows, fills). One line
// each, so FD-102 and FD-84 add theirs at the end without touching these (merge=union in .gitattributes).
export const HISTORY_PARTS: readonly HistoryPart[] = [
  episodesPart,
  callsPart,
  workflowsPart,
  fillsPart,
];
