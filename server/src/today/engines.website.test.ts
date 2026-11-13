import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freezeClock, makeDeps, type TestDeps } from '../../test/helpers.js';
import { recordInbound } from '../conversations/core.js';
import { getSchedulingRules, saveSchedulingRules } from '../scheduling/rules.js';
import { seedSite } from '../site/seed.js';
import { enginesFor } from './engines.js';

// Thursday 2026-11-12, 10:00 in Phoenix: the practice week began Monday 2026-11-09 at 00:00 (07:00Z).
const NOW = new Date('2026-11-12T17:00:00.000Z');
let restore: () => void;
let deps: TestDeps;
beforeEach(() => {
  restore = freezeClock(NOW.toISOString());
  deps = makeDeps().deps;
});
afterEach(() => restore());

const line = () => enginesFor(deps, NOW).cards.flatMap((c) => c.lines).find((l) => l.key === 'website');
const selfBookable = (types: string[]) => {
  const rules = getSchedulingRules(deps.db);
  saveSchedulingRules(deps.db, { ...rules, types: rules.types.map((x) => ({ ...x, self_bookable: types.includes(x.type) })) });
};
function hold(state: string, closedAt: string | null): void {
  const conv = recordInbound(deps.db, { channel: 'sms', address: '+16025550162', body: 'Hi' }).conversation.id;
  deps.db
    .prepare(
      `INSERT INTO booking_holds (public_id, state, source, type, date, start, end, provider_id, lang, conversation_id, created_at, expires_at, closed_at)
       VALUES (?, ?, 'site', 'prophy', '2026-11-20', '09:00', '10:00', 'p1', 'en', ?, ?, ?, ?)`,
    )
    .run(`bh_${Math.random().toString(36).slice(2).padEnd(22, 'x').slice(0, 22)}`, state, conv, closedAt ?? NOW.toISOString(), NOW.toISOString(), closedAt);
}

describe("Today's Website and booking line", () => {
  it('Available with no published page, Setting up with pages but no type, Live with the week’s online bookings', () => {
    selfBookable([]);
    expect(line()).toEqual({ key: 'website', label: 'Website and booking', state: 'available', detail: null, href: null });
    seedSite(deps.db);
    expect(line()).toMatchObject({ state: 'setting_up', detail: null });
    // A type that needs a plan first is never online, whatever is stored (written around FD-28's validator).
    const rules = getSchedulingRules(deps.db);
    const stored = { ...rules, types: rules.types.map((x) => ({ ...x, self_bookable: x.type === 'root_canal' })) };
    deps.db.prepare("UPDATE settings SET value = ? WHERE key = 'scheduling_rules'").run(JSON.stringify(stored));
    expect(line()?.state).toBe('setting_up');

    selfBookable(['prophy']);
    hold('booked', '2026-11-09T07:00:00.000Z'); // Monday 00:00, the week's first instant
    hold('booked', '2026-11-12T16:00:00.000Z');
    hold('booked', '2026-11-09T06:59:59.000Z'); // Sunday night: last week
    hold('expired', '2026-11-11T16:00:00.000Z');
    hold('pending', null);
    expect(line()).toEqual({ key: 'website', label: 'Website and booking', state: 'live', detail: '2 online bookings this week', href: null });

    deps.db.prepare("UPDATE site_pages SET archived = 1 WHERE published IS NOT NULL").run();
    expect(line()?.state).toBe('available');
  });
});
