import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freezeClock, makeDeps, testEnv, type TestDeps } from '../../test/helpers.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import type { ReviewPlatformInfo } from '../integrations/contracts/reviews.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { setEnabled } from '../integrations/store.js';
import { storeReviewPage, upsertPlatforms } from '../reputation/store.js';
import { enginesFor } from './engines.js';

const NOW = new Date('2026-11-10T17:00:00.000Z');
let restore: () => void;
let deps: TestDeps;
beforeEach(() => {
  restore = freezeClock(NOW.toISOString());
  // Stand-in token made at run time: the connector row is all the line reads.
  deps = makeDeps({ env: testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: 'http://127.0.0.1:9', MOCK_REVIEWS_TOKEN: randomBytes(24).toString('hex') }) }).deps;
});
afterEach(() => restore());

const line = () => enginesFor(deps, NOW).cards.flatMap((c) => c.lines).find((l) => l.key === 'reputation');
const platform = (key: ReviewPlatformInfo['key'], connected: boolean, rating: number | null, review_count: number): ReviewPlatformInfo => ({
  key,
  name: key,
  connected,
  rating,
  review_count,
  public_url: null,
  review_url: null,
});

describe("Today's Reviews and reputation line", () => {
  it('Available without a reviews connector, Setting up with none connected, Live with its average and replies due', () => {
    expect(line()).toEqual({ key: 'reputation', label: 'Reviews and reputation', state: 'available', detail: null, href: null });

    seedConnectorsFromEnv(deps.db, deps.env, parseSettingsKey(deps.env.SETTINGS_KEY));
    expect(line()).toEqual({ key: 'reputation', label: 'Reviews and reputation', state: 'setting_up', detail: null, href: '/reputation' });
    upsertPlatforms(deps.db, [platform('google', false, 4.9, 10)]);
    expect(line()?.state).toBe('setting_up');

    upsertPlatforms(deps.db, [platform('google', true, 4.9, 520), platform('yelp', true, 4.4, 88), platform('zocdoc', false, 2.0, 50)]);
    const at = '2026-11-09T17:00:00.000Z';
    storeReviewPage(
      deps.db,
      [
        { id: 'r1', seq: 1, platform: 'google', author: 'Pell T.', rating: 2, body: 'Slow.', posted_at: at, reply: null },
        { id: 'r2', seq: 2, platform: 'google', author: 'Ada K.', rating: 5, body: 'Great.', posted_at: at, reply: null },
        { id: 'r3', seq: 3, platform: 'yelp', author: 'Max V.', rating: 5, body: 'Kind.', posted_at: at, reply: { body: 'Thanks!', at } },
      ],
      3,
    );
    deps.db.prepare("UPDATE reviews SET dismissed_at = ? WHERE external_id = 'r2'").run(at);
    // (520 × 4.9 + 88 × 4.4) / 608 = 4.83; a platform that is not connected is not counted. Needs reply: unreplied and not dismissed.
    expect(line()).toEqual({ key: 'reputation', label: 'Reviews and reputation', state: 'live', detail: '4.8★ · 1 need a reply', href: '/reputation' });

    // A disabled connector is no connector.
    const id = deps.db.prepare("SELECT id FROM integrations WHERE role = 'reviews'").pluck().get() as number;
    setEnabled(deps.db, id, false);
    expect(line()?.state).toBe('available');
  });
});
