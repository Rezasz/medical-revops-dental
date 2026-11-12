// The Languages section's words, pure (plan FD-43): why a language cannot be switched on, where to go about it, and a
// tagged suite's chip. Languages.tsx only lays these out. The reason comes from the server's gate, so this never
// decides anything: it says it.

import { serverNow } from '../../lib/clock';
import type { LanguageStatus, LanguageSuite, TestSuiteView } from '@contracts';
import { GATE_MIN_CASES } from '@contracts';
import type { Tone } from '../../lib/format';
import { runChip, type ChipTone } from '../suites/model';

/** The Tests page, where a blocked language is fixed. */
export const TESTS_PATH = '/assistant/tests';

const quoted = (name: string | null): string => `“${name ?? 'this suite'}”`;

/** What follows "{Language} can't be switched on yet: ". */
function reasonText(s: LanguageStatus): string {
  const b = s.blocked;
  if (!b) return '';
  const suite = quoted(b.suite);
  switch (b.reason) {
    case 'not_covered':
      return `the code guardrails don't cover ${s.name} yet. A developer adds its word lists first.`;
    case 'no_suite':
      return `there is no ${s.name} test suite. Create one tagged ${s.name} in Tests.`;
    case 'suite_too_small':
      return `${suite} needs at least ${GATE_MIN_CASES} cases, including an emergency and a money question.`;
    case 'never_run':
      return `${suite} hasn't been run yet.`;
    case 'running':
      return `${suite} is running now. Check back when it finishes.`;
    case 'failing':
      return `${suite} failed its last run${b.passed !== null && b.total !== null ? ` (${b.passed}/${b.total})` : ''}.`;
    case 'stale':
      return `the setup changed since ${suite} last passed. Run it again.`;
  }
}

/** The line under a language's switch: "On.", the ready line, or why it cannot be switched on. */
export function gateText(s: LanguageStatus): string {
  if (s.on) return 'On.';
  if (!s.blocked) {
    const passed = s.suites.map((x) => `${quoted(x.name)} passed ${x.latest?.cases_passed ?? 0}/${x.latest?.cases_total ?? 0}`);
    return `Ready to switch on — ${passed.join(', ')} on this setup.`;
  }
  return `${s.name} can't be switched on yet: ${reasonText(s)}`;
}

/** Under a blocked row: the suite to run, or the Tests page. Nothing for a language that is on, ready, or not covered. */
export function runLink(s: LanguageStatus): { label: string; path: string } | null {
  const b = s.blocked;
  if (s.on || !b || b.reason === 'not_covered') return null;
  if (b.suite_id === null) return { label: 'Open Tests', path: TESTS_PATH };
  return { label: `Run ${b.suite ?? 'suite'}`, path: `${TESTS_PATH}?suite=${b.suite_id}` };
}

const TAG_TONE: Record<ChipTone, Tone> = { success: 'green', danger: 'red', warning: 'orange', muted: 'muted', accent: 'navy' };

/** A tagged suite's chip (FD-42's words): its latest run, or a pass that the setup has moved on from. */
export function suiteChip(s: LanguageSuite, now: Date = serverNow()): { text: string; tone: Tone } {
  const view: TestSuiteView = { id: s.id, name: s.name, lang: null, case_ids: [], latest_run: s.latest };
  // A fingerprint is 64 hex characters, so '' never equals a run's: not current reads as a changed setup.
  const chip = runChip(view, s.current && s.latest ? s.latest.setup_fingerprint : '', now);
  return { text: chip.text, tone: TAG_TONE[chip.tone] };
}

/** The Notice after a refused switch: the gate's reason as read back for that language. */
export function refusalText(s: LanguageStatus | undefined): string {
  if (!s?.blocked) return `${s?.name ?? 'That language'} couldn't be switched on just now. Try again.`;
  // It was refused as an off language, whatever the read says it is now.
  return gateText({ ...s, on: false });
}
