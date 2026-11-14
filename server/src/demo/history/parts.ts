import { adsPart } from './ads.js';
import { callsPart } from './calls.js';
import { contentPart } from './content.js';
import { episodesPart } from './episodes.js';
import { fillsPart } from './fills.js';
import { reputationPart } from './reputation.js';
import { socialPart } from './social.js';
import { surveyPart } from './survey.js';
import type { HistoryPart } from './types.js';
import { websitePart } from './website.js';
import { workflowsPart } from './workflows.js';

// The parts that plan a day, in the order their actions are merged (conversations, calls, workflows, fills). One line
// each, so FD-102 and FD-84 add theirs at the end without touching these (merge=union in .gitattributes).
export const HISTORY_PARTS: readonly HistoryPart[] = [
  episodesPart,
  callsPart,
  workflowsPart,
  fillsPart,
  websitePart,
  adsPart,
  reputationPart,
  contentPart,
  socialPart,
  surveyPart,
];
