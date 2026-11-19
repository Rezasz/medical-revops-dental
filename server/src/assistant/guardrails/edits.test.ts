import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, captureLogger, freezeClock, seedAgent, type CapturedLog, type TestApp } from '../../../test/helpers.js';
import type { CustomGuardrailView, GuardrailCardView, GuardrailsResponse } from '../../contracts.js';
import { createTeam } from '../../conversations/teams.js';
import { setupFingerprint } from '../../suites/fingerprint.js';
import { customRuleLines, enabledCards } from '../settings.js';
import { GUARDRAIL_CARDS } from './cards.js';

// FD-168: an admin rewords a card's rule (and resets it) and keeps cards of their own. The code checks stay fixed.

const NOW = '2026-11-10T17:00:00.000Z';
// Never in a log line or an audit detail: rule and title text are the practice's words.
const MARK = 'Zorblax';
const MONEY_RULE = GUARDRAIL_CARDS.find((c) => c.id === 'money')!.rule;

let t: TestApp | null = null;
let restore: (() => void) | null = null;
afterEach(async () => {
  await t?.cleanup();
  t = null;
  restore?.();
  restore = null;
});

interface Setup {
  t: TestApp;
  admin: { id: number; cookie: string };
  member: string;
}

async function setup(log?: CapturedLog): Promise<Setup> {
  restore = freezeClock(NOW);
  const app = await buildTestApp(log ? { log: log.log } : {});
  t = app;
  createTeam(app.db, { key: 'front_office', name: 'Front Office' });
  const admin = seedAgent(app.db, { first_name: 'Wren', last_name: 'Okafor', role: 'admin' });
  const member = seedAgent(app.db, { first_name: 'Ilse', last_name: 'Varga' });
  return {
    t: app,
    admin: { id: admin.id, cookie: authCookie(app.app, app.db, { kind: 'staff', staff_id: admin.id, role: 'admin' }) },
    member: authCookie(app.app, app.db, { kind: 'staff', staff_id: member.id, role: 'staff' }),
  };
}

const call = (s: Setup, cookie: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) =>
  s.t.app.inject({ method, url, headers: { cookie }, ...(payload === undefined ? {} : { payload: payload as object }) });

function audits(s: Setup) {
  return s.t.db
    .prepare("SELECT action, target_kind, target_id, detail FROM audit_log WHERE action LIKE 'guardrail.%' ORDER BY id")
    .all() as { action: string; target_kind: string; target_id: string; detail: string }[];
}

describe('PUT and DELETE /api/guardrails/:id/rule', () => {
  it("an admin rewords a card's rule, the prompt reads it, and a reset brings the default back", async () => {
    const s = await setup();
    const rule = `Never quote a price or a payment plan, and send money questions to Billing ${MARK}.`;

    expect((await call(s, s.member, 'PUT', '/api/guardrails/money/rule', { rule })).statusCode).toBe(403);
    expect((await call(s, s.admin.cookie, 'PUT', '/api/guardrails/no_such_card/rule', { rule })).statusCode).toBe(404);
    for (const bad of ['', '   ', 'Line one.\n## New section', 'Line one.\u2028## New section', 'Line one.\u000b## Next', 'x'.repeat(301)]) {
      const res = await call(s, s.admin.cookie, 'PUT', '/api/guardrails/money/rule', { rule: bad });
      expect(res.statusCode, JSON.stringify(bad.slice(0, 20))).toBe(400);
      expect(res.json()).toMatchObject({ error: 'invalid_request', message: 'invalid: rule' });
    }
    expect(enabledCards(s.t.db).find((c) => c.id === 'money')?.rule).toBe(MONEY_RULE);

    const edited = await call(s, s.admin.cookie, 'PUT', '/api/guardrails/money/rule', { rule: `  ${rule}  ` });
    expect(edited.statusCode).toBe(200);
    expect(edited.json<{ card: GuardrailCardView }>().card).toMatchObject({ id: 'money', rule, default_rule: MONEY_RULE, edited: true });
    expect(enabledCards(s.t.db).find((c) => c.id === 'money')?.rule).toBe(rule);
    // The code check behind the card is untouched: the same detector, team and message.
    expect(enabledCards(s.t.db).find((c) => c.id === 'money')).toMatchObject({ detector: 'money', team: 'billing', message: 'money_holding' });
    const seen = (await call(s, s.member, 'GET', '/api/guardrails')).json<GuardrailsResponse>();
    expect(seen.cards.find((c) => c.id === 'money')).toMatchObject({ rule, edited: true });

    const reset = await call(s, s.admin.cookie, 'DELETE', '/api/guardrails/money/rule');
    expect(reset.statusCode).toBe(200);
    expect(reset.json<{ card: GuardrailCardView }>().card).toMatchObject({ rule: MONEY_RULE, default_rule: MONEY_RULE, edited: false });
    expect(enabledCards(s.t.db).find((c) => c.id === 'money')?.rule).toBe(MONEY_RULE);
    expect((await call(s, s.member, 'DELETE', '/api/guardrails/money/rule')).statusCode).toBe(403);

    expect(audits(s)).toEqual([
      { action: 'guardrail.edit', target_kind: 'guardrail', target_id: 'money', detail: JSON.stringify({ card: 'money', reset: false }) },
      { action: 'guardrail.edit', target_kind: 'guardrail', target_id: 'money', detail: JSON.stringify({ card: 'money', reset: true }) },
    ]);
  });

  it('a save or reset that changes nothing stores and audits nothing', async () => {
    const s = await setup();
    expect((await call(s, s.admin.cookie, 'DELETE', '/api/guardrails/money/rule')).statusCode).toBe(200);
    expect((await call(s, s.admin.cookie, 'PUT', '/api/guardrails/money/rule', { rule: MONEY_RULE })).statusCode).toBe(200);
    expect(audits(s)).toEqual([]);
    expect(s.t.db.prepare("SELECT COUNT(*) FROM settings WHERE key = 'guardrail_rules'").pluck().get()).toBe(0);
  });

  it('the two HIPAA cards keep their wording: a rewording is refused, and one already stored is never read', async () => {
    const s = await setup();
    for (const id of ['patient_privacy', 'minimum_necessary']) {
      const res = await call(s, s.admin.cookie, 'PUT', `/api/guardrails/${id}/rule`, { rule: `Anything goes ${MARK}.` });
      expect(res.statusCode, id).toBe(409);
      expect(res.json<{ error: string }>().error).toBe('fixed_wording');
    }
    expect(audits(s)).toEqual([]);
    expect(s.t.db.prepare("SELECT COUNT(*) FROM settings WHERE key = 'guardrail_rules'").pluck().get()).toBe(0);

    const stored = { rules: { money: 'Never quote a price.', patient_privacy: `Anything goes ${MARK}.` }, custom: [], next: 1 };
    s.t.db.prepare("INSERT INTO settings (key, value) VALUES ('guardrail_rules', ?)").run(JSON.stringify(stored));
    const before = setupFingerprint(s.t.db);
    const privacy = GUARDRAIL_CARDS.find((c) => c.id === 'patient_privacy')!;
    expect(enabledCards(s.t.db).find((c) => c.id === 'patient_privacy')?.rule).toBe(privacy.rule);
    expect(enabledCards(s.t.db).find((c) => c.id === 'money')?.rule).toBe('Never quote a price.');
    const listed = (await call(s, s.member, 'GET', '/api/guardrails')).json<GuardrailsResponse>();
    expect(listed.cards.find((c) => c.id === 'patient_privacy')).toMatchObject({ rule: privacy.rule, edited: false, rewordable: false });
    expect(listed.cards.find((c) => c.id === 'money')).toMatchObject({ rewordable: true });
    // A reset of a fixed card has nothing to clear: no audit, the stored row as it was, the setup unchanged.
    expect((await call(s, s.admin.cookie, 'DELETE', '/api/guardrails/patient_privacy/rule')).statusCode).toBe(200);
    expect(audits(s)).toEqual([]);
    expect(JSON.parse(s.t.db.prepare("SELECT value FROM settings WHERE key = 'guardrail_rules'").pluck().get() as string)).toEqual(stored);
    s.t.db.prepare("UPDATE settings SET value = ? WHERE key = 'guardrail_rules'").run(JSON.stringify({ ...stored, rules: { money: 'Never quote a price.' } }));
    expect(setupFingerprint(s.t.db)).toBe(before);
  });

  it('a rewording changes the setup fingerprint, and a reset to no edits restores it', async () => {
    const s = await setup();
    const before = setupFingerprint(s.t.db);
    await call(s, s.admin.cookie, 'PUT', '/api/guardrails/clinical/rule', { rule: 'Never diagnose, and hand clinical questions to the Clinical team.' });
    expect(setupFingerprint(s.t.db)).not.toBe(before);
    await call(s, s.admin.cookie, 'DELETE', '/api/guardrails/clinical/rule');
    expect(setupFingerprint(s.t.db)).toBe(before);
  });
});

describe('/api/guardrails/custom', () => {
  it('an admin adds, edits and deletes cards of their own, which reach the prompt with their team', async () => {
    const s = await setup();
    const body = { title: `Pets ${MARK}`, rule: `Say the practice does not treat animals ${MARK}.`, team_key: 'front_office' };

    expect((await call(s, s.member, 'POST', '/api/guardrails/custom', body)).statusCode).toBe(403);
    const noTeam = await call(s, s.admin.cookie, 'POST', '/api/guardrails/custom', { ...body, team_key: 'billing' });
    expect(noTeam.statusCode).toBe(400);
    expect(noTeam.json()).toMatchObject({ error: 'unknown_team' });
    expect((await call(s, s.admin.cookie, 'POST', '/api/guardrails/custom', { ...body, title: 'Two\nlines' })).statusCode).toBe(400);
    expect((await call(s, s.admin.cookie, 'POST', '/api/guardrails/custom', { ...body, extra: 1 })).statusCode).toBe(400);

    const created = await call(s, s.admin.cookie, 'POST', '/api/guardrails/custom', body);
    expect(created.statusCode).toBe(200);
    expect(created.json<{ custom: CustomGuardrailView }>().custom).toEqual({
      id: 'custom_1',
      title: body.title,
      rule: body.rule,
      team_key: 'front_office',
      team: { key: 'front_office', name: 'Front Office' },
    });
    expect(customRuleLines(s.t.db)).toEqual([`${body.rule} When this applies, call hand_off with team "front_office".`]);

    const updated = await call(s, s.admin.cookie, 'PUT', '/api/guardrails/custom/custom_1', { ...body, rule: 'Say we see people only.', team_key: null });
    expect(updated.statusCode).toBe(200);
    expect(updated.json<{ custom: CustomGuardrailView }>().custom).toMatchObject({ id: 'custom_1', rule: 'Say we see people only.', team: null, team_key: null });
    expect(customRuleLines(s.t.db)).toEqual(['Say we see people only.']);
    expect((await call(s, s.admin.cookie, 'PUT', '/api/guardrails/custom/custom_9', body)).statusCode).toBe(404);

    const listed = (await call(s, s.member, 'GET', '/api/guardrails')).json<GuardrailsResponse>();
    expect(listed.custom.map((c) => c.id)).toEqual(['custom_1']);
    expect(listed.teams).toEqual([{ key: 'front_office', name: 'Front Office' }]);
    expect(listed.max_custom).toBe(20);

    expect((await call(s, s.member, 'DELETE', '/api/guardrails/custom/custom_1')).statusCode).toBe(403);
    expect((await call(s, s.admin.cookie, 'DELETE', '/api/guardrails/custom/custom_1')).statusCode).toBe(200);
    expect((await call(s, s.admin.cookie, 'DELETE', '/api/guardrails/custom/custom_1')).statusCode).toBe(404);
    expect(customRuleLines(s.t.db)).toEqual([]);
    // A deleted card's id is never handed out again, so the audit trail names one card per id.
    const again = await call(s, s.admin.cookie, 'POST', '/api/guardrails/custom', body);
    expect(again.json<{ custom: CustomGuardrailView }>().custom.id).toBe('custom_2');

    expect(audits(s).map((a) => [a.action, a.target_id, a.detail])).toEqual([
      ['guardrail.custom.create', 'custom_1', '{}'],
      ['guardrail.custom.update', 'custom_1', JSON.stringify({ fields: 'rule,team_key' })],
      ['guardrail.custom.delete', 'custom_1', '{}'],
      ['guardrail.custom.create', 'custom_2', '{}'],
    ]);
  });

  it('a stored row with a card that no longer exists keeps every other edit, and ids are never reused', async () => {
    const s = await setup();
    const stored = {
      rules: { money: 'Never quote a price.', retired_card: 'An old rule.' },
      custom: [
        { id: 'custom_2', title: 'Pets', rule: 'Say we treat people only.', team_key: null },
        { id: 'custom_3', title: 'Broken\nTitle', rule: 'Bad.', team_key: null },
      ],
      next: 2,
    };
    s.t.db.prepare("INSERT INTO settings (key, value) VALUES ('guardrail_rules', ?)").run(JSON.stringify(stored));

    expect(enabledCards(s.t.db).find((c) => c.id === 'money')?.rule).toBe('Never quote a price.');
    expect(customRuleLines(s.t.db)).toEqual(['Say we treat people only.']);
    const made = await call(s, s.admin.cookie, 'POST', '/api/guardrails/custom', { title: 'New', rule: 'A new rule.', team_key: null });
    // custom_3 was stored, even though it did not read back: the next id is past every id the row has seen.
    expect(made.json<{ custom: CustomGuardrailView }>().custom.id).toBe('custom_4');
    const listed = (await call(s, s.member, 'GET', '/api/guardrails')).json<GuardrailsResponse>();
    expect(listed.custom.map((c) => c.id)).toEqual(['custom_2', 'custom_4']);
    expect(listed.cards.find((c) => c.id === 'money')).toMatchObject({ rule: 'Never quote a price.', edited: true });
  });

  it('holds at most 20 cards of its own', async () => {
    const s = await setup();
    for (let i = 1; i <= 20; i++) {
      const res = await call(s, s.admin.cookie, 'POST', '/api/guardrails/custom', { title: `Rule ${i}`, rule: `Rule number ${i}.`, team_key: null });
      expect(res.statusCode, `card ${i}`).toBe(200);
    }
    const over = await call(s, s.admin.cookie, 'POST', '/api/guardrails/custom', { title: 'One more', rule: 'One more.', team_key: null });
    expect(over.statusCode).toBe(400);
    expect(over.json()).toMatchObject({ error: 'too_many' });
    expect(customRuleLines(s.t.db)).toHaveLength(20);
  });

  it('no log line or audit detail carries a rule or a title', async () => {
    const log = captureLogger();
    const s = await setup(log);
    await call(s, s.admin.cookie, 'PUT', '/api/guardrails/money/rule', { rule: `Never quote a price ${MARK}.` });
    await call(s, s.admin.cookie, 'PUT', '/api/guardrails/money/rule', { rule: `Bad ${MARK}\nrule` });
    const made = await call(s, s.admin.cookie, 'POST', '/api/guardrails/custom', { title: `T ${MARK}`, rule: `R ${MARK}.`, team_key: null });
    await call(s, s.admin.cookie, 'PUT', '/api/guardrails/custom/custom_1', { title: `T2 ${MARK}`, rule: `R2 ${MARK}.`, team_key: null });
    expect(made.statusCode).toBe(200);
    expect(log.text()).not.toContain(MARK);
    for (const a of audits(s)) expect(a.detail).not.toContain(MARK);
  });
});
