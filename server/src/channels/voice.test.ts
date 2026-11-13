import { afterEach, describe, expect, it } from 'vitest';
import { pino } from 'pino';
import { captureLogger, fakeWaSender, fakeWaSessions, testEnv, TEST_SETTINGS_KEY, tmpDb, type CapturedLog, type TmpDb } from '../../test/helpers.js';
import type { Env } from '../env.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { setEnabled } from '../integrations/store.js';
import { setClockForTests } from '../lib/clock.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { callerHangsUp, listMockCalls, setDesk, simulateInboundCall } from '../mocks/voice/calls.js';
import { createVoiceModule } from '../mocks/voice/module.js';
import { getPracticeProfile } from '../practice/profile.js';
import { createChannelRegistry, type ChannelRegistry } from './registry.js';
import { seedChannelsFromEnv } from './seed.js';
import { ChannelError } from './types.js';

// FD-64's voice adapter against FD-63's mock voice provider, in this process. Invented numbers only.
const key = parseSettingsKey(TEST_SETTINGS_KEY);
const CALLER = '+16025550161';
const PATIENT = '+14805550162';

const open: { mocks: RunningMocks[]; tmps: TmpDb[] } = { mocks: [], tmps: [] };
afterEach(async () => {
  for (const m of open.mocks.splice(0)) await m.close();
  for (const t of open.tmps.splice(0)) t.cleanup();
  setClockForTests(null);
});

interface Rig {
  m: RunningMocks;
  t: TmpDb;
  registry: ChannelRegistry;
  log: CapturedLog;
  env: Env;
}

/** The practice's voice channel seeded from the env, as SEED_CONNECTORS=mocks does, over the in-process provider. */
async function rig(): Promise<Rig> {
  // The provider never decides on its own during a test: the app answers or forwards.
  const m = await startMocks({ modules: [dentrixModule, createVoiceModule({ pollMs: 3_600_000, decideMs: 3_600_000 })] });
  open.mocks.push(m);
  const t = tmpDb();
  open.tmps.push(t);
  const env = testEnv({
    SEED_CONNECTORS: 'mocks',
    MOCKS_URL: m.url,
    MOCK_VOICE_API_KEY: m.ctx.secret('MOCK_VOICE_API_KEY'),
    MOCK_VOICE_WEBHOOK_SECRET: m.ctx.secret('MOCK_VOICE_WEBHOOK_SECRET'),
  });
  expect(seedChannelsFromEnv(t.db, env, key).created).toContain('voice');
  const log = captureLogger();
  const registry = createChannelRegistry({ db: t.db, env, log: log.log, waSender: fakeWaSender(), waSessions: fakeWaSessions() });
  return { m, t, registry, log, env };
}

const codeOf = async (p: Promise<unknown>): Promise<string> =>
  p.then(
    () => 'ok',
    (err: unknown) => (err instanceof ChannelError ? err.code : `threw:${String(err)}`),
  );

describe('the voice adapter', () => {
  it('the env seeds the voice channel with the practice phone, and the registry builds it with its webhook secret', async () => {
    const r = await rig();
    const row = r.t.db.prepare("SELECT provider, config, enabled FROM integrations WHERE kind = 'channel' AND role = 'voice'").get() as { provider: string; config: string; enabled: number };
    expect(row.provider).toBe('mock_voice');
    expect(JSON.parse(row.config)).toEqual({ base_url: r.m.url, from_number: getPracticeProfile(r.t.db).phone });
    expect(row.enabled).toBe(1);
    expect(r.registry.forChannel('voice')).toMatchObject({ channel: 'voice', from: getPracticeProfile(r.t.db).phone });
    expect(r.registry.voiceControl?.()).not.toBeNull();
    expect(r.registry.webhookSecret('voice')).toBe(r.m.ctx.secret('MOCK_VOICE_WEBHOOK_SECRET'));
    expect(r.registry.webhookSecret('sms')).toBeNull();

    // Without the two env names nothing is seeded, and the registry has no voice channel.
    const bare = tmpDb();
    open.tmps.push(bare);
    const without = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: r.m.url });
    expect(seedChannelsFromEnv(bare.db, without, key).created).not.toContain('voice');
    const none = createChannelRegistry({ db: bare.db, env: without, log: pino({ level: 'silent' }), waSender: fakeWaSender(), waSessions: fakeWaSessions() });
    expect(none.forChannel('voice')).toBeNull();
    expect(none.voiceControl?.()).toBeNull();
    expect(none.webhookSecret('voice')).toBeNull();
    // A disabled voice channel offers nothing either.
    setEnabled(r.t.db, (r.t.db.prepare("SELECT id FROM integrations WHERE role = 'voice'").pluck().get() as number), false);
    r.registry.reload();
    expect(r.registry.forChannel('voice')).toBeNull();
    expect(r.registry.voiceControl?.()).toBeNull();
  });

  it('a send without a call id dials; with one it says into the call', async () => {
    const r = await rig();
    const voice = r.registry.forChannel('voice')!;
    const dialled = await voice.send(PATIENT, { body: 'Hi, this is the virtual assistant at the practice.' }, { client_ref: 'send_1' });
    const placed = listMockCalls(r.m.ctx).find((c) => c.id === dialled.provider_message_id);
    expect(placed).toMatchObject({ direction: 'outbound', to: PATIENT, opening: 'Hi, this is the virtual assistant at the practice.', client_ref: 'send_1' });

    const { id } = simulateInboundCall(r.m.ctx, { from: CALLER });
    const said = await voice.send(CALLER, { body: 'Hello, how can I help?' }, { client_ref: 'send_2', call_id: id });
    const call = listMockCalls(r.m.ctx).find((c) => c.id === id);
    // The first say answers the ringing call.
    expect(call).toMatchObject({ state: 'in_progress', answered_by: 'agent' });
    expect(call?.turns.map((t) => [t.id, t.speaker, t.text])).toEqual([[said.provider_message_id, 'agent', 'Hello, how can I help?']]);
  });

  it('a caller who hung up first: saying is unavailable, hanging up resolves and logs already_ended; an unknown call throws', async () => {
    const r = await rig();
    const voice = r.registry.forChannel('voice')!;
    const control = r.registry.voiceControl!()!;
    const { id } = simulateInboundCall(r.m.ctx, { from: CALLER });
    await voice.send(CALLER, { body: 'Hello.' }, { call_id: id });
    callerHangsUp(r.m.ctx, id);
    expect(await codeOf(voice.send(CALLER, { body: 'Are you there?' }, { call_id: id }))).toBe('unavailable');
    expect(await codeOf(control.hangup(id))).toBe('ok');
    const ended = r.log.lines().filter((l) => l.outcome === 'already_ended');
    expect(ended).toEqual([expect.objectContaining({ call_id: id, level: 30 })]);
    // A call the provider does not know is a failure, not an end.
    expect(await codeOf(control.hangup('call_unknown'))).toBe('unavailable');
    expect(await codeOf(control.forward('call_unknown'))).toBe('unavailable');
    // The log carries ids and codes only.
    expect(r.log.text()).not.toContain(CALLER);
    expect(r.log.text()).not.toContain('Are you there?');
  });

  it('forward puts an inbound call through to the desk; an outbound call is never forwarded', async () => {
    const r = await rig();
    const voice = r.registry.forChannel('voice')!;
    const control = r.registry.voiceControl!()!;
    setDesk(r.m.ctx, 'free');
    const { id } = simulateInboundCall(r.m.ctx, { from: CALLER });
    expect(await codeOf(control.forward(id))).toBe('ok');
    const dialled = await voice.send(PATIENT, { body: 'Hi, this is the virtual assistant.' });
    expect(await codeOf(control.forward(dialled.provider_message_id))).toBe('unavailable');
    // Hanging up a live call ends it.
    expect(await codeOf(control.hangup(dialled.provider_message_id))).toBe('ok');
    expect(listMockCalls(r.m.ctx).find((c) => c.id === dialled.provider_message_id)?.state).toBe('ended');
  });
});

