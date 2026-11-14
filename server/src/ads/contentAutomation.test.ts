// FD-73's Repurpose top ads (FD-76's sixth automation) over a real database, FD-7's ads mock in-process behind the seeded
// `ads` connector, and a scripted model (never the real one). Booked patients are written row by row as their own stages
// write them (FD-67's attribution, the conversation's visit_booked, FD-18's mirror), by each campaign's own id.
// Mondays 08:00 in Phoenix are 15:00Z in November.
import { afterEach, describe, expect, it } from 'vitest';
import { fakeChatModel, makeDeps, seedAgent, testEnv, TEST_SETTINGS_KEY, type FakeChatModel, type TestDeps, type TmpDb } from '../../test/helpers.js';
import { switchAutomation, runAutomations } from '../content/automations.js';
import { getItem } from '../content/store.js';
import type { ChatRequest } from '../contracts.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import { addEvent, openPatientConversation } from '../conversations/core.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { setClockForTests } from '../lib/clock.js';
import { adsModule } from '../mocks/ads/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';

const DAY = 86_400_000;
const SYSTEM = { kind: 'system' } as const;
const CAPTION = 'Meet the team behind so many bright Phoenix smiles. #smile #phoenix #dentist';
const answer = (body: string): string => JSON.stringify({ title: 'Meet the team', body, visual: 'The team waving in the bright front office' });

let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
  setClockForTests(null);
});

async function rig(reply: (req: ChatRequest, i: number) => string = () => answer(CAPTION), env: Parameters<typeof testEnv>[0] = {}) {
  let clockMs = Date.parse('2026-11-12T17:00:00.000Z'); // Thursday
  setClockForTests(() => clockMs);
  const mocks: RunningMocks = await startMocks({ modules: [adsModule] });
  cleanups.push(() => mocks.close());
  const model: FakeChatModel = fakeChatModel((req, i) => ({ content: reply(req, i), tool_calls: [] }));
  const made: { deps: TestDeps; tmp: TmpDb } = makeDeps({
    chatModel: model,
    env: testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_ADS_TOKEN: mocks.token('ads'), MOCK_ADS_WEBHOOK_SECRET: mocks.ctx.secret('MOCK_ADS_WEBHOOK_SECRET'), ...env }),
  });
  cleanups.push(async () => {
    await made.deps.connectors.close();
    made.tmp.cleanup();
  });
  const { deps } = made;
  seedConnectorsFromEnv(deps.db, deps.env, parseSettingsKey(TEST_SETTINGS_KEY));
  seedAgent(deps.db, { first_name: 'Odo', last_name: 'Quarry' });
  switchAutomation(deps.db, 'top_ads', true, SYSTEM);
  const signal = new AbortController().signal;
  let seq = 0;
  /** A patient the campaign brought: its attribution, the booked visit two hours later, and the mirror's appointment. */
  const bookedFrom = (campaignId: string, status = 'scheduled'): void => {
    seq += 1;
    const conv = openPatientConversation(deps.db, { channel: 'sms', address: `+160255501${String(seq).padStart(2, '0')}` }, SYSTEM).conversation.id;
    const at = clockMs - 3 * DAY;
    deps.db
      .prepare("INSERT INTO attributions (source, conversation_id, ref, page_id, utm_source, utm_medium, utm_campaign, click_id, created_at) VALUES ('form', ?, NULL, NULL, 'google', 'cpc', ?, NULL, ?)")
      .run(conv, campaignId, new Date(at).toISOString());
    addEvent(deps.db, conv, 'visit_booked', { appointment_id: `apt_t${seq}`, rescheduled: false, via: 'assistant' }, SYSTEM, new Date(at + 2 * 3_600_000).toISOString());
    deps.db
      .prepare(
        `INSERT INTO crm_appointments (id, patient_id, provider_id, date, start, end, type, procedures, status, booked_by, pms_updated_at, synced_at)
         VALUES (?, ?, 'prov_1', '2026-12-20', '09:00', '10:00', 'new_patient', '[]', ?, 'online', ?, ?)`,
      )
      .run(`apt_t${seq}`, `pat_t${seq}`, status, new Date(at).toISOString(), new Date(at).toISOString());
  };
  return {
    deps,
    db: deps.db,
    model,
    bookedFrom,
    at: (iso: string) => void (clockMs = Date.parse(iso)),
    run: (only?: string) => runAutomations(deps, new Date(clockMs), signal, only),
    posts: () => deps.db.prepare("SELECT id, source_ref FROM content_items WHERE source = 'top_ad' ORDER BY id").all() as { id: number; source_ref: string }[],
    lastError: () => deps.db.prepare("SELECT last_error FROM content_automations WHERE key = 'top_ads'").pluck().get() as string | null,
  };
}

describe('repurpose top ads', () => {
  it('repurpose top ads drafts one post for a new top campaign, once, and nothing without a booked patient', async () => {
    const r = await rig();
    // A cancelled appointment is no booked patient: the week has no top campaign, and the model is never asked.
    r.bookedFrom('ad_0002', 'cancelled');
    r.at('2026-11-16T14:59:00.000Z'); // Monday 07:59: not yet due
    expect(await r.run()).toEqual({ top_ads: 0 });
    r.at('2026-11-16T15:00:00.000Z'); // Monday 08:00
    expect(await r.run()).toEqual({ top_ads: 0 });
    expect([r.posts(), r.model.requests.length, r.lastError()]).toEqual([[], 0, null]);

    // One booked patient each for the $85-a-day Search campaign and the $15-a-day YouTube one: a tie on booked, so the
    // lower cost per booked patient wins, though Search's id sorts first. Booked mid-week, they wait for next Monday.
    r.at('2026-11-18T17:00:00.000Z');
    r.bookedFrom('ad_0001');
    r.bookedFrom('ad_0007');
    expect(await r.run()).toEqual({ top_ads: 0 });
    r.at('2026-11-23T15:05:00.000Z'); // Monday 08:05
    expect(await r.run()).toEqual({ top_ads: 1 });
    const [first] = r.posts();
    expect(first?.source_ref).toBe('ad_0007');
    expect(getItem(r.db, first!.id)).toMatchObject({
      type: 'social_post',
      title: 'Meet the team',
      body: CAPTION,
      channels: ['instagram', 'facebook'],
      source: 'top_ad',
      source_label: 'From a top ad',
      ai: true,
      status: 'in_review',
      featured: null,
    });
    // The model read the campaign's name and type as data, and nothing about a patient.
    expect(r.model.requests).toHaveLength(1);
    const asked = r.model.requests[0]!.messages.map((m) => m.content).join('\n');
    expect(asked).toMatch(/<ad_campaign>\n[^<]*Meet the team · 30 s[^<]*\n<\/ad_campaign>/);
    expect(asked).not.toMatch(/\+1602|pat_t|apt_t/);

    // Later ticks that week, and the next Monday with the same leader, make nothing more and ask the model nothing.
    r.at('2026-11-23T15:10:00.000Z');
    expect(await r.run()).toEqual({ top_ads: 0 });
    r.at('2026-11-30T15:00:00.000Z');
    expect(await r.run()).toEqual({ top_ads: 0 });
    expect([r.posts().length, r.model.requests.length]).toEqual([1, 1]);

    // Two more booked patients make Search the new top campaign: one post for it, the Monday after.
    r.at('2026-12-02T17:00:00.000Z');
    r.bookedFrom('ad_0001');
    r.bookedFrom('ad_0001');
    r.at('2026-12-07T15:00:00.000Z');
    expect(await r.run()).toEqual({ top_ads: 1 });
    expect(r.posts().map((p) => p.source_ref)).toEqual(['ad_0007', 'ad_0001']);
    expect(r.model.requests).toHaveLength(2);
    expect(r.lastError()).toBeNull();
  });

  it('without a model it makes nothing and notes no_model; a draft the content check refuses makes nothing', async () => {
    const none = await rig();
    none.model.keyed = false;
    none.bookedFrom('ad_0003');
    none.at('2026-11-16T15:00:00.000Z');
    expect(await none.run()).toEqual({ top_ads: 0 });
    expect([none.posts(), none.lastError(), none.model.requests.length]).toEqual([[], 'no_model', 0]);
    // No claim was taken, so a key added later that week makes the post.
    none.model.keyed = true;
    // The content series' model (FD-83) is the one asked about, and the one called.
    expect(new Set(none.model.asked)).toEqual(new Set(['content_series']));
    none.at('2026-11-16T15:05:00.000Z');
    expect(await none.run()).toEqual({ top_ads: 1 });
    expect(none.lastError()).toBeNull();

    // A caption with a price is refused by the content check: nothing is made, and the week is not asked again.
    const priced = await rig(() => answer('New patient exams from $49 this month only. #smile #phoenix'));
    priced.bookedFrom('ad_0003');
    priced.at('2026-11-16T15:00:00.000Z');
    expect(await priced.run()).toEqual({ top_ads: 0 });
    expect([priced.posts(), priced.lastError(), priced.model.requests.length]).toEqual([[], 'content_unsafe', 1]);
    priced.at('2026-11-16T15:05:00.000Z');
    expect(await priced.run()).toEqual({ top_ads: 0 });
    expect(priced.model.requests).toHaveLength(1);
  });
});
