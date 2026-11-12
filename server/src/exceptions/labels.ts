// The words an exception reads as (FD-54). Pure; the timeline, the card and the item titles share them.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/** 'Mar 4' from 2027-03-04; anything that is not a date is returned as it came. */
export function shortDate(date: string): string {
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(date);
  const month = m ? MONTHS[Number(m[1]) - 1] : undefined;
  return m && month ? `${month} ${Number(m[2])}` : date;
}

// The procedures a frequency limit is likely to name; one not listed shows as its code.
const CDT_WORDS: Record<string, string> = {
  D0120: 'Exam',
  D1110: 'Cleaning',
  D0274: 'Bitewing x-rays',
  D0330: 'Panoramic x-ray',
};

const sentence = (words: string): string => {
  const spaced = words.replace(/_/g, ' ').trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

const REASONS: Record<string, string> = {
  inactive: 'Coverage inactive',
  no_subscriber: 'Subscriber not found',
  payer_unavailable: "Payer didn't answer",
};

/** A reason code as a person reads it. `data.until` is the date a frequency limit reopens. */
export function reasonLabel(reason: string, data: Record<string, unknown> = {}): string {
  if (Object.hasOwn(REASONS, reason)) return REASONS[reason] as string;
  const code = /^frequency_(D\d{4})$/.exec(reason)?.[1];
  if (code) {
    const word = Object.hasOwn(CDT_WORDS, code) ? `${CDT_WORDS[code]} (${code})` : code;
    return typeof data.until === 'string' ? `${word} not covered until ${shortDate(data.until)}` : `${word} limit reached`;
  }
  return sentence(reason);
}

const ACTIONS: Record<string, string> = { mark_verified: 'Marked verified', recheck: 'Rechecked', self_pay: 'Marked self-pay' };
const OUTCOMES: Record<string, string> = {
  raised: 'Needs attention',
  verified: 'Verified',
  rechecked_ok: 'Verified on recheck',
  self_pay: 'Self-pay',
  visit_cancelled: 'Visit cancelled',
  visit_passed: 'Visit passed',
  // FD-57's records-request outcomes (PM consult 31): they would read as "Signed in dentrix" through the fallback.
  signed_in_dentrix: 'Signed in Dentrix',
  still_listed: 'Still unsigned in Dentrix',
  sent_email: 'Sent by email',
  sent_fax: 'Sent by fax',
  sent_portal: 'Sent through the portal',
  sent_in_person: 'Handed over in person',
  approve_failed: 'Approval failed',
};

export const actionWords = (action: string): string => (Object.hasOwn(ACTIONS, action) ? (ACTIONS[action] as string) : sentence(action));
export const outcomeWords = (outcome: string): string => (Object.hasOwn(OUTCOMES, outcome) ? (OUTCOMES[outcome] as string) : sentence(outcome));
/** A check's key as a word: 'eligibility' → 'Eligibility'. */
export const checkWord = (key: string): string => sentence(key);

/** A check's schedule in words, for its workflow page. */
export function scheduleWords(jobs: readonly { kind: 'nightly' | 'open_hours' | 'every'; at?: string; every_minutes?: number }[]): string {
  return jobs
    .map((j) => (j.kind === 'nightly' ? `Nightly at ${j.at ?? ''}` : j.kind === 'open_hours' ? `Every ${j.every_minutes} minutes while the office is open` : `Every ${j.every_minutes} minutes`))
    .join(' · ');
}
