import { afterEach, describe, expect, it } from 'vitest';
import { buildTestApp, fakeChatModel, testEnv, type TestApp } from '../../test/helpers.js';
import { maskArgs } from '../actions/redact.js';
import { runAction } from '../actions/run.js';
import { signSlot, slotKey, SLOT_TTL_MS, whenLabel } from '../actions/slots.js';
import type { ChannelRegistry } from '../channels/registry.js';
import type { ChannelProvider } from '../channels/types.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import { PRACTICE_TIME_ZONE, type Slot } from '../contracts.js';
import { createAssistantEngine } from '../assistant/engine.js';
import { claimsCompletion } from '../assistant/complete.js';
import { ScenarioInput, upsertScenario } from '../assistant/scenarios.js';
import { listMessages, recordInbound } from '../conversations/core.js';
import { createTeam } from '../conversations/teams.js';
import type { ChatRequest, ChatResponse } from '../contracts.js';
import type { AppointmentType } from '../integrations/contracts/pms.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { realNowMs, setClockForTests } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { startMocks } from '../mocks/harness.js';
import { findSlotsFor } from '../scheduling/service.js';
import { bookingText } from './texts.js';

const TODAY = '2026-11-10';
const TOMORROW = '2026-11-11';
let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
  setClockForTests(null);
});

interface Rig {
  t: TestApp;
  sent: { to: string; body: string }[];
}

async function rig(): Promise<Rig> {
  const at = zonedInstant(TODAY, '10:00', PRACTICE_TIME_ZONE).getTime();
  setClockForTests(() => at);
  const mocks = await startMocks({ modules: [dentrixModule] });
  cleanups.push(() => mocks.close());
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_DENTRIX_TOKEN: mocks.token('dentrix') });
  const t = await buildTestApp({ env });
  cleanups.push(() => t.cleanup());
  seedConnectorsFromEnv(t.db, env, parseSettingsKey(env.SETTINGS_KEY));
  const sent: Rig['sent'] = [];
  const inner: ChannelRegistry = t.deps.channels;
  const sms: ChannelProvider = {
    channel: 'sms',
    integrationId: 0,
    from: '+16025550100',
    async send(to, content) {
      sent.push({ to, body: content.body });
      return { provider_message_id: `sms_${sent.length}` };
    },
  };
  let webchatSent = 0;
  // The website chat's side, for the engine's replies (F2's test); its sends are not texts.
  const webchat: ChannelProvider = { channel: 'webchat', integrationId: 0, from: 'site', send: async () => ({ provider_message_id: `wc_${(webchatSent += 1)}` }) };
  t.deps.channels = { forChannel: (c) => (c === 'sms' ? sms : c === 'webchat' ? webchat : inner.forChannel(c)), reload: () => inner.reload(), webhookSecret: (c) => inner.webhookSecret(c) };
  return { t, sent };
}

async function offered(r: Rig, i = 0): Promise<Slot> {
  const found = await findSlotsFor(r.t.deps, { type: 'prophy', from: TOMORROW, to: TOMORROW });
  if (!found.ok || found.slots.length <= i) throw new Error('no cleaning offered tomorrow');
  return found.slots[i]!;
}

/** FD-29's signed slot for this conversation, as find_slots hands it out. */
function slotIdFor(r: Rig, conversationId: number, s: Slot, type: AppointmentType = 'prophy'): string {
  return signSlot(slotKey(parseSettingsKey(r.t.deps.env.SETTINGS_KEY)), {
    v: 1,
    conversation_id: conversationId,
    type,
    date: s.date,
    start: s.start,
    end: s.end,
    provider_id: s.provider_id,
    operatory_id: s.operatory_id,
    block_id: s.block_id,
    expires_ms: realNowMs() + SLOT_TTL_MS,
  });
}

const person = (phone: string) => ({ first_name: 'Delphine', last_name: "O'Hara-Vance", date_of_birth: '1988-06-14', phone });
const hold = (r: Rig, conversationId: number, args: Record<string, unknown>, dryRun = false) =>
  runAction(r.t.deps, conversationId, 'hold_slot', args, { actor: { kind: 'assistant' }, dryRun });
const holds = (r: Rig) =>
  r.t.db.prepare('SELECT source, origin_conversation_id, phone, date, start, provider_id, type FROM booking_holds ORDER BY id').all() as Record<string, unknown>[];
const HELD = (s: Slot) => `I've held ${whenLabel(s)} for 10 minutes. We've texted the number you gave — reply YES there to confirm.`;

describe('hold_slot', () => {
  it('hold_slot works on webchat and email, refuses phone channels, and dry-run holds nothing', async () => {
    const r = await rig();
    const chat = recordInbound(r.t.db, { channel: 'webchat', address: 'webchat-visitor-0101', body: 'Can I book a cleaning?' }).conversation.id;
    const mail = recordInbound(r.t.db, { channel: 'email', address: 'visitor.three@example.com', body: 'A cleaning, please' }).conversation.id;
    const text = recordInbound(r.t.db, { channel: 'sms', address: '+16025550161', body: 'A cleaning, please' }).conversation.id;
    const first = await offered(r, 0);

    // A dry run checks everything and holds nothing.
    const dry = await hold(r, chat, { slot_id: slotIdFor(r, chat, first), ...person('(480) 555-0162') }, true);
    expect(dry).toMatchObject({ ok: true, value: { dry_run: true } });
    expect(holds(r)).toEqual([]);
    expect(r.sent).toEqual([]);

    const chatSlot = slotIdFor(r, chat, first);
    const onChat = await hold(r, chat, { slot_id: chatSlot, ...person('(480) 555-0162') });
    expect(onChat).toMatchObject({ ok: true, say: HELD(first) });
    expect(holds(r)).toEqual([{ source: 'chat', origin_conversation_id: chat, phone: '+14805550162', date: first.date, start: first.start, provider_id: first.provider_id, type: 'prophy' }]);
    expect(r.sent.map((m) => m.to)).toEqual(['+14805550162']);
    // The trace keeps the slot id and nothing of the person.
    expect(onChat.trace.args).toEqual({ slot_id: chatSlot });
    expect(maskArgs('hold_slot', { slot_id: 'x', ...person('+14805550162'), lang: 'en', extra: 'Delphine' })).toEqual({ slot_id: 'x' });

    const second = await offered(r, 1);
    const onMail = await hold(r, mail, { slot_id: slotIdFor(r, mail, second), ...person('+16235550163'), lang: 'es' });
    expect(onMail).toMatchObject({ ok: true });
    expect(holds(r)).toHaveLength(2);

    // A text or a call is already on a phone: it books there, it is never held for one.
    const onSms = await hold(r, text, { slot_id: slotIdFor(r, text, second), ...person('+16025550161') });
    expect(onSms).toMatchObject({ ok: false, error: 'not_allowed' });
    // Another conversation's slot id is not this one's.
    const stolen = await hold(r, mail, { slot_id: slotIdFor(r, chat, second), ...person('+16235550164') });
    expect(stolen).toMatchObject({ ok: false, error: 'invalid' });
    expect(holds(r)).toHaveLength(2);
  });

  it('a type outside ONLINE_BOOKABLE is refused', async () => {
    const r = await rig();
    const chat = recordInbound(r.t.db, { channel: 'webchat', address: 'webchat-visitor-0102', body: 'A crown?' }).conversation.id;
    const s = await offered(r);
    const res = await hold(r, chat, { slot_id: slotIdFor(r, chat, s, 'crown_prep'), ...person('+14805550165') });
    expect(res).toMatchObject({ ok: false, error: 'not_allowed' });
    expect(holds(r)).toEqual([]);
    expect(r.sent).toEqual([]);
  });
});

// F2 (M5a-contracts): the engine runs a completing action itself only where the catalog allows it, and a hold's answer
// is never read as a claim that something was done.
describe('F2: completion only where its action is allowed', () => {
  it("a hold's answer is never read as a claim, in English or Spanish", () => {
    // hold_slot's say, word for word, as Part 1 wrote it (texts.ts); the labels are FD-29's whenLabel.
    const EN = "I've held Tue, Nov 17 at 9:00 AM for 10 minutes. We've texted the number you gave — reply YES there to confirm.";
    const ES_9 = 'Reservé mar 17 nov a las 9:00 a. m. por 10 minutos. Enviamos un mensaje al número que nos dio — responda SÍ allí para confirmar.';
    const ES_1 = 'Reservé mar 17 nov a la 1:00 p. m. por 10 minutos. Enviamos un mensaje al número que nos dio — responda SÍ allí para confirmar.';
    expect(bookingText('HELD', 'en', { when: whenLabel({ date: '2026-11-17', start: '09:00' }) })).toBe(EN);
    expect(bookingText('HELD', 'es', { when: whenLabel({ date: '2026-11-17', start: '09:00' }, 'es') })).toBe(ES_9);
    expect(bookingText('HELD', 'es', { when: whenLabel({ date: '2026-11-17', start: '13:00' }, 'es') })).toBe(ES_1);
    for (const text of [EN, ES_9, ES_1]) expect(claimsCompletion(text), text).toBe(false);
    // The claims still read as claims.
    for (const text of ["You're booked for Tue, Nov 17 at 9:00 AM.", 'Le reservé su cita del mar 17 nov.', 'Su cita quedó confirmada.']) expect(claimsCompletion(text), text).toBe(true);
  });

  it('a pick on webchat never runs book_slot in code; the assistant holds it with hold_slot', async () => {
    const r = await rig();
    createTeam(r.t.db, { key: 'front_office', name: 'Front office' });
    upsertScenario(
      r.t.db,
      ScenarioInput.parse({
        key: 'book_visit',
        title: 'Book a visit',
        when_applies: 'The patient wants to book a cleaning.',
        steps: '1. Offer times with @find_slots.\n2. Book the one they pick with @book_slot, or on website chat @hold_slot.',
        policy: 'auto',
        team_key: 'front_office',
        completes_with: 'book_slot',
      }),
    );
    const FLAGS = { emergency: false, money: false, clinical: false, prescription: false, complaint: false, person: false, opt_out: false };
    const CLEAN = { price: false, diagnosis: false, necessity: false, guarantee: false, impersonation: false, claims_action: false };
    let offeredIds: { slot_id: string; label: string }[] = [];
    let round = 0;
    let loop: ((req: ChatRequest) => ChatResponse)[] = [];
    r.t.deps.chatModel = fakeChatModel(async (req) => {
      const system = req.messages[0]?.content ?? '';
      if (system.startsWith('You sort the new messages'))
        return { content: JSON.stringify({ scenario_key: 'book_visit', confidence: 'high', language: 'en', reason: 'fits', flags: FLAGS, summary: 'Wants a cleaning.' }), tool_calls: [] };
      if (system.startsWith('You check a reply')) return { content: JSON.stringify(CLEAN), tool_calls: [] };
      const step = loop[Math.min(round, loop.length - 1)]!;
      round += 1;
      return step(req);
    });
    const ADDRESS = 'webchat-visitor-0103';
    const engine = createAssistantEngine(r.t.deps);
    // The clock moves a second per message, so each reply answers the visitor's newer message (the gate's rule 3).
    let clockMs = zonedInstant(TODAY, '10:00', PRACTICE_TIME_ZONE).getTime();
    setClockForTests(() => clockMs);
    const writes = (body: string) => {
      clockMs += 1_000;
      return recordInbound(r.t.db, { channel: 'webchat', address: ADDRESS, body }).conversation.id;
    };
    const runTurn = () => {
      clockMs += 1_000;
      return engine.runTurn(id, { signal: new AbortController().signal });
    };
    const lastTool = (req: ChatRequest) => {
      const m = [...req.messages].reverse().find((x) => x.role === 'tool');
      return JSON.parse(m && m.role === 'tool' ? m.content : '{}') as { value?: { options?: { slot_id: string; label: string }[] } };
    };
    const id = writes('Can I book a cleaning?');
    round = 0;
    loop = [
      () => ({ content: null, tool_calls: [{ id: 'c1', name: 'find_slots', arguments: JSON.stringify({ type: 'prophy' }) }] }),
      (req) => {
        offeredIds = lastTool(req).value?.options ?? [];
        return { content: `Options: ${offeredIds.map((o, i) => `${i + 1}) ${o.label}`).join(' ')}`, tool_calls: [] };
      },
    ];
    await runTurn();
    expect(offeredIds.length).toBeGreaterThan(1);

    // The visitor picks: on webchat book_slot is never allowed, so the engine does not try it; the model asks for the number.
    writes('2');
    round = 0;
    loop = [() => ({ content: 'Great. What mobile number should we text, and your name and date of birth?', tool_calls: [] })];
    const pick = await runTurn();
    expect(pick.steps.filter((s) => s.kind === 'completion')).toEqual([]);
    expect(pick.steps.filter((s) => s.kind === 'action' && (s.detail as { name?: string }).name === 'book_slot')).toEqual([]);
    expect(pick.outcome).toBe('replied');

    // The model holds it; hold_slot's answer goes out as written.
    writes("Delphine O'Hara-Vance, 1988-06-14, (480) 555-0166");
    round = 0;
    loop = [() => ({ content: null, tool_calls: [{ id: 'c2', name: 'hold_slot', arguments: JSON.stringify({ slot_id: offeredIds[1]!.slot_id, ...person('(480) 555-0166') }) }] })];
    const held = await runTurn();
    expect(held.outcome).toBe('replied');
    const replies = listMessages(r.t.db, id).filter((m) => m.direction === 'out' && m.kind === 'message');
    expect(replies.at(-1)?.body).toBe(`I've held ${offeredIds[1]!.label.replace(/ with .*$/, '')} for 10 minutes. We've texted the number you gave — reply YES there to confirm.`);
    expect(holds(r)).toMatchObject([{ source: 'chat', origin_conversation_id: id, phone: '+14805550166' }]);
    expect(r.sent.map((m) => m.to)).toEqual(['+14805550166']);
  });
});
