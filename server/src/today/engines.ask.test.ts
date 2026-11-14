import { afterEach, describe, expect, it } from 'vitest';
import { makeDeps, testEnv, type TestDeps, type TmpDb } from '../../test/helpers.js';
import { setClockForTests } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import { PRACTICE_TIME_ZONE } from '../contracts.js';
import { enginesFor } from './engines.js';

// FD-59's line on Today's card 03 ("Your engines"): Ask AI ⌘K is Live with an LLM key, else Available. Its own file, so the
// line merges beside FD-122's without a shared test list.
const NOW = zonedInstant('2026-11-11', '07:05', PRACTICE_TIME_ZONE);

let made: { deps: TestDeps; tmp: TmpDb } | undefined;
afterEach(async () => {
  if (made) {
    await made.deps.connectors.close();
    made.tmp.cleanup();
  }
  made = undefined;
  setClockForTests(null);
});

function fresh(env: Parameters<typeof testEnv>[0] = {}): TestDeps {
  setClockForTests(() => NOW.getTime());
  made = makeDeps({ env: testEnv(env) });
  return made.deps;
}

describe('the Ask AI line', () => {
  it('is Live with an LLM key and Available without one, in card 03 after the exceptions line', () => {
    const keyed = enginesFor(fresh(), NOW);
    const automation = keyed.cards.find((c) => c.key === 'automation');
    const line = automation?.lines.find((l) => l.key === 'ask_ai');
    expect(line).toEqual({ key: 'ask_ai', label: 'Ask AI ⌘K', state: 'live', detail: null, href: '/assistant' });
    // After the exceptions line, whatever else sits between or beyond: never a fixed index, never the card's whole list.
    const keys = automation?.lines.map((l) => l.key) ?? [];
    expect(keys.indexOf('ask_ai')).toBeGreaterThan(keys.indexOf('exceptions'));
    expect(keys.indexOf('exceptions')).toBeGreaterThanOrEqual(0);
    // It is on that card only, and it counts as Live.
    expect(keyed.cards.filter((c) => c.lines.some((l) => l.key === 'ask_ai')).map((c) => c.key)).toEqual(['automation']);
    expect(keyed.live_total).toBeGreaterThanOrEqual(1);

    made?.tmp.cleanup();
    made = undefined;
    // No key for the ⌘K assistant's provider; every other task ready (FD-83).
    const noKey = fresh();
    noKey.chatModel.keyed = (task) => task !== 'copilot';
    const keyless = enginesFor(noKey, NOW);
    expect(keyless.cards.flatMap((c) => c.lines).find((l) => l.key === 'ask_ai')).toEqual({ key: 'ask_ai', label: 'Ask AI ⌘K', state: 'available', detail: null, href: '/assistant' });
    // One Live line fewer for the same install.
    expect(keyless.live_total).toBe(keyed.live_total - 1);
  });
});
