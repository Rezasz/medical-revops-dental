// The front desk's KPIs (FD-80): what the assistant resolved, what went to a person, and how fast each replied. Each reads
// the function that already counts it; transfer and the person's reply time have none, so they count the episodes here.

import { listTeams } from '../../conversations/teams.js';
import { handledBetween } from '../../today/handled.js';
import { handledBy } from '../live.js';
import type { KpiDef } from './registry.js';
import { episodesIn, medianValue, noData, okValue, ratio, tooFew, MIN_RATIO_DENOMINATOR } from './values.js';

export const containment: KpiDef = {
  key: 'containment',
  group: 'front_desk',
  label: 'Resolved by the assistant',
  how: 'Conversations the assistant handled alone, with no hand-off and no reply from a person, out of the conversations patients started in the range.',
  window: 'range',
  better: 'higher',
  noun: 'conversations',
  source: 'Conversations',
  async compute(deps, r) {
    const h = handledBetween(deps.db, new Date(r.start), new Date(r.end));
    return ratio(h.by_assistant, h.conversations);
  },
};

export const transferRate: KpiDef = {
  key: 'transfer_rate',
  group: 'front_desk',
  label: 'Handed to a person',
  how: 'Conversations the assistant handed to a team, out of all the conversations that began in the range.',
  window: 'range',
  better: 'lower',
  noun: 'conversations',
  source: 'Conversations',
  async compute(deps, r, now) {
    const eps = episodesIn(deps, r, now);
    return ratio(eps.filter((e) => e.handoff_at !== null).length, eps.length);
  },
};

export const assistantReply: KpiDef = {
  key: 'assistant_reply',
  group: 'front_desk',
  label: "Assistant's first reply",
  how: "The median time from a patient's first message to the assistant's first reply, over the conversations the assistant handled. It is the figure on the Live tab.",
  window: 'range',
  better: 'lower',
  noun: null,
  source: 'Conversations',
  async compute(deps, r, now) {
    const eps = episodesIn(deps, r, now);
    // the Live tab's own figure: the assistant row's median over its own episodes
    const median = handledBy(eps, listTeams(deps.db)).find((row) => row.key === 'assistant')?.first_reply?.median ?? null;
    const sample = eps.filter((e) => e.handled_by === 'assistant' && e.first_assistant_reply_s !== null).length;
    if (median === null || sample === 0) return noData();
    return sample < MIN_RATIO_DENOMINATOR ? tooFew(sample) : okValue(median, 'seconds');
  },
};

export const personReply: KpiDef = {
  key: 'person_reply',
  group: 'front_desk',
  label: 'First reply by a person',
  how: "The median business time from the hand-off (or the patient's first message) to the first reply by a person, over every team. Only the practice's open hours count.",
  window: 'range',
  better: 'lower',
  noun: null,
  source: 'Conversations',
  async compute(deps, r, now) {
    const sample = episodesIn(deps, r, now).flatMap((e) => (e.first_person_reply_min === null ? [] : [e.first_person_reply_min]));
    return medianValue(sample, 'business_min');
  },
};
