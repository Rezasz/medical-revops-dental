import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freezeClock, makeDeps, testEnv, type TestDeps } from '../../test/helpers.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { setEnabled } from '../integrations/store.js';
import { storeSnapshot } from '../visibility/store.js';
import { enginesFor } from './engines.js';

const NOW = new Date('2026-11-10T17:00:00.000Z');
const DAY = 86_400_000;
let restore: () => void;
let deps: TestDeps;
beforeEach(() => {
  restore = freezeClock(NOW.toISOString());
  // Stand-in token made at run time: the connector row is all the line reads.
  deps = makeDeps({ env: testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: 'http://127.0.0.1:9', MOCK_VISIBILITY_TOKEN: randomBytes(24).toString('hex') }) }).deps;
});
afterEach(() => restore());

const line = (now: Date = NOW) => enginesFor(deps, now).cards.flatMap((c) => c.lines).find((l) => l.key === 'visibility');
const snapshot = (at: string) =>
  storeSnapshot(
    deps.db,
    {
      as_of: '2026-11-10',
      scores: [
        { key: 'google_position', value: 5.3, trend: [{ date: '2026-11-10', value: 5.3 }] },
        { key: 'ai_share', value: 33.3, trend: [{ date: '2026-11-10', value: 33.3 }] },
        { key: 'answers_owned', value: 7, trend: [{ date: '2026-11-10', value: 7 }] },
        { key: 'aio_citations', value: 4, trend: [{ date: '2026-11-10', value: 4 }] },
      ],
      queries: [],
    },
    at,
  );

describe("Today's Local search visibility line", () => {
  it('sits in the GTM card; Available without a connector, Setting up with one and no sync, Live after a sync', () => {
    const card = enginesFor(deps, NOW).cards.find((c) => c.key === 'gtm');
    expect(card?.lines.map((l) => l.key)).toContain('visibility');
    expect(line()).toEqual({ key: 'visibility', label: 'Local search visibility', state: 'available', detail: null, href: '/campaigns/seo' });

    seedConnectorsFromEnv(deps.db, deps.env, parseSettingsKey(deps.env.SETTINGS_KEY));
    expect(line()).toEqual({ key: 'visibility', label: 'Local search visibility', state: 'setting_up', detail: null, href: '/campaigns/seo' });

    snapshot(NOW.toISOString());
    expect(line()).toEqual({ key: 'visibility', label: 'Local search visibility', state: 'live', detail: 'Avg. Google position 5.3 · 7 answers owned', href: '/campaigns/seo' });

    // A disabled connector is no connector.
    const id = deps.db.prepare("SELECT id FROM integrations WHERE role = 'visibility'").pluck().get() as number;
    setEnabled(deps.db, id, false);
    expect(line()?.state).toBe('available');
  });

  it('Live needs a sync in the last 2 days', () => {
    seedConnectorsFromEnv(deps.db, deps.env, parseSettingsKey(deps.env.SETTINGS_KEY));
    snapshot(NOW.toISOString());
    expect(line(new Date(NOW.getTime() + 2 * DAY - 1_000))?.state).toBe('live');
    // Two days and a minute on, the numbers are too old to call Live: Setting up, with no figures.
    expect(line(new Date(NOW.getTime() + 2 * DAY + 60_000))).toEqual({ key: 'visibility', label: 'Local search visibility', state: 'setting_up', detail: null, href: '/campaigns/seo' });
  });
});
