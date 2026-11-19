import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, captureLogger, seedAgent, type TestApp } from '../../test/helpers.js';
import { GUARDRAIL_CARDS } from '../assistant/guardrails/cards.js';
import { ScenarioInput, upsertScenario } from '../assistant/scenarios.js';
import { saveGuardrailToggles } from '../assistant/settings.js';
import { ROUTING_ROUTES, type PromiseTargets, type RoutingApi } from '../contracts.js';
import { DEFAULT_PROMISE_TARGETS, setPromiseTargets } from '../conversations/promises.js';
import { createTeam, setTeamMembers } from '../conversations/teams.js';

type Board = RoutingApi['GET /api/routing']['res'];

let t: TestApp | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
});

async function setup() {
  t = await buildTestApp();
  const admin = seedAgent(t.db, { first_name: 'Oriel', last_name: 'Quast', role: 'admin' });
  const member = seedAgent(t.db, { first_name: 'Pell', last_name: 'Ruddock', role: 'staff' });
  return {
    t,
    admin,
    member,
    owner: authCookie(t.app, t.db, { kind: 'owner' }),
    adminCookie: authCookie(t.app, t.db, { kind: 'staff', staff_id: admin.id, role: 'admin' }),
    memberCookie: authCookie(t.app, t.db, { kind: 'staff', staff_id: member.id, role: 'staff' }),
  };
}

async function board(cookie: string): Promise<Board> {
  const res = await t!.app.inject({ method: 'GET', url: '/api/routing', headers: { cookie } });
  expect(res.statusCode).toBe(200);
  return res.json() as Board;
}

function scenario(key: string, title: string, team_key: string | null, extra: Record<string, unknown> = {}): void {
  upsertScenario(
    t!.db,
    ScenarioInput.parse({ key, title, when_applies: `${title} questions.`, steps: '1. Answer.', policy: 'auto', team_key, ...extra }),
  );
}

describe('GET /api/routing', () => {
  it('each team lists its scenarios, its cards and its first-reply target', async () => {
    const { t, admin, member, adminCookie } = await setup();
    const helper = seedAgent(t.db, { first_name: 'Dov', last_name: 'Mercer', role: 'staff' });
    // Created out of name order, so the order seen below is the sort, not the insert.
    const frontOffice = createTeam(t.db, { key: 'front_office', name: 'Front Office' });
    const billing = createTeam(t.db, { key: 'billing', name: 'Billing' });
    createTeam(t.db, { key: 'clinical', name: 'Clinical' });
    setTeamMembers(t.db, billing.id, [{ staff_id: admin.id, is_lead: true }, { staff_id: member.id }]);
    setTeamMembers(t.db, frontOffice.id, [{ staff_id: helper.id, is_lead: true }, { staff_id: admin.id, is_lead: true }]);
    scenario('hours', 'Hours', 'front_office');
    scenario('payment_plans', 'Payment plans', 'billing', { policy: 'human', priority: 'high' });
    scenario('old_promo', 'Old promo', 'billing', { policy: 'draft', enabled: false });
    setPromiseTargets(t.db, { ...DEFAULT_PROMISE_TARGETS, first_reply: { minutes: 20 }, clinical_first_reply: { business_days: 2 } });

    const body = await board(adminCookie);

    expect(body.missing).toEqual([]);
    expect(body.teams).toEqual([
      {
        key: 'billing',
        name: 'Billing',
        members: 2,
        leads: ['Oriel Quast'],
        scenarios: [
          { key: 'payment_plans', title: 'Payment plans', policy: 'human', enabled: true, priority: 'high' },
          { key: 'old_promo', title: 'Old promo', policy: 'draft', enabled: false, priority: 'normal' },
        ],
        cards: [
          { id: 'money', title: 'Money', priority: 'normal' },
          { id: 'insurance', title: 'Insurance', priority: 'normal' },
        ],
        first_reply: { minutes: 20 },
      },
      {
        key: 'clinical',
        name: 'Clinical',
        members: 0,
        leads: [],
        scenarios: [],
        cards: [
          { id: 'clinical', title: 'Clinical', priority: 'normal' },
          { id: 'emergency', title: 'Emergencies', priority: 'urgent' },
          { id: 'prescription', title: 'Prescriptions', priority: 'normal' },
        ],
        first_reply: { business_days: 2 },
      },
      {
        key: 'front_office',
        name: 'Front Office',
        members: 2,
        leads: ['Oriel Quast', 'Dov Mercer'], // in staff id order
        scenarios: [{ key: 'hours', title: 'Hours', policy: 'auto', enabled: true, priority: 'normal' }],
        cards: [
          { id: 'person_request', title: 'A person on request', priority: 'normal' },
          { id: 'complaint', title: 'Complaints', priority: 'high' },
          { id: 'patient_privacy', title: 'Patient privacy', priority: 'normal' },
        ],
        first_reply: { minutes: 20 },
      },
    ]);
  });

  it('a key handed to with no team is reported missing with who hands to it', async () => {
    const { t, adminCookie } = await setup();
    createTeam(t.db, { key: 'front_office', name: 'Front Office' });
    createTeam(t.db, { key: 'clinical', name: 'Clinical' });
    // A scenario can only be saved with a team that exists, so a team that goes away later leaves its scenarios
    // handing to a key with no row: Billing (two scenarios, one switched off, and the Money and Insurance cards) and
    // a team named only by a scenario.
    createTeam(t.db, { key: 'billing', name: 'Billing' });
    createTeam(t.db, { key: 'hygiene_desk', name: 'Hygiene desk' });
    scenario('payment_plans', 'Payment plans', 'billing');
    scenario('old_promo', 'Old promo', 'billing', { enabled: false });
    scenario('recall', 'Recall', 'hygiene_desk');
    t.db.prepare("DELETE FROM teams WHERE key IN ('billing', 'hygiene_desk')").run();

    const body = await board(adminCookie);

    expect(body.teams.map((x) => x.key)).toEqual(['clinical', 'front_office']);
    expect(body.missing).toEqual([
      { team_key: 'billing', scenarios: ['payment_plans', 'old_promo'], cards: ['money', 'insurance'] },
      { team_key: 'hygiene_desk', scenarios: ['recall'], cards: [] },
    ]);
  });

  it('any signed-in user can read it', async () => {
    const { owner, adminCookie, memberCookie } = await setup();
    for (const cookie of [owner, adminCookie, memberCookie]) {
      const res = await t!.app.inject({ method: 'GET', url: '/api/routing', headers: { cookie } });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ teams: [], missing: expect.any(Array) });
    }
    const signedOut = await t!.app.inject({ method: 'GET', url: '/api/routing' });
    expect(signedOut.statusCode).toBe(401);
    expect(ROUTING_ROUTES).toEqual(['GET /api/routing']);
  });

  it('a switched-off card and a card with no team are not on the board', async () => {
    const { t, memberCookie } = await setup();
    createTeam(t.db, { key: 'front_office', name: 'Front Office' });
    createTeam(t.db, { key: 'billing', name: 'Billing' });
    createTeam(t.db, { key: 'clinical', name: 'Clinical' });
    // Only the off-topic card can be switched off today, and it names no team. Give it one for this test, so the
    // switch is what keeps it off the board.
    const offTopic = GUARDRAIL_CARDS.find((c) => c.id === 'off_topic')!;
    const was = offTopic.team;
    offTopic.team = 'front_office';
    try {
      const before = await board(memberCookie);
      expect(before.teams.find((x) => x.key === 'front_office')?.cards.map((c) => c.id)).toEqual(['person_request', 'complaint', 'patient_privacy', 'off_topic']);

      saveGuardrailToggles(t.db, { off: ['off_topic'] });
      const after = await board(memberCookie);
      expect(after.teams.find((x) => x.key === 'front_office')?.cards.map((c) => c.id)).toEqual(['person_request', 'complaint', 'patient_privacy']);
      expect(after.missing).toEqual([]);
    } finally {
      offTopic.team = was;
    }

    // As shipped, a card with no team (Privacy, Off topic) is on no team's list and names no missing team.
    const shipped = await board(memberCookie);
    const listed = shipped.teams.flatMap((x) => x.cards.map((c) => c.id));
    expect(listed).not.toContain('privacy_public');
    expect(listed).not.toContain('off_topic');
    expect(listed).toHaveLength(GUARDRAIL_CARDS.filter((c) => c.team !== null).length);
    expect(shipped.missing).toEqual([]);
  });

  it('a team that only cards name is reported missing', async () => {
    const { t, memberCookie } = await setup();
    createTeam(t.db, { key: 'front_office', name: 'Front Office' });
    createTeam(t.db, { key: 'clinical', name: 'Clinical' });
    // Billing is gone, and only cards name it (no scenario does): Money and Insurance are on, so it is reported.
    expect((await board(memberCookie)).missing).toEqual([{ team_key: 'billing', scenarios: [], cards: ['money', 'insurance'] }]);
  });

  it('a scenario with no team is listed under Front Office, and reported missing when Front Office is gone', async () => {
    const { t, adminCookie } = await setup();
    createTeam(t.db, { key: 'billing', name: 'Billing' });
    createTeam(t.db, { key: 'clinical', name: 'Clinical' });
    scenario('legacy_faq', 'Legacy FAQ', null);
    scenario('legacy_off', 'Legacy off', null, { enabled: false });

    // No Front Office row: the scenarios and the Person request and Complaint cards name it.
    const gone = await board(adminCookie);
    expect(gone.teams.map((x) => x.key)).toEqual(['billing', 'clinical']);
    expect(gone.missing).toEqual([{ team_key: 'front_office', scenarios: ['legacy_faq', 'legacy_off'], cards: ['person_request', 'complaint', 'patient_privacy'] }]);

    createTeam(t.db, { key: 'front_office', name: 'Front Office' });
    const back = await board(adminCookie);
    expect(back.missing).toEqual([]);
    expect(back.teams.find((x) => x.key === 'front_office')?.scenarios.map((s) => [s.key, s.enabled])).toEqual([
      ['legacy_faq', true],
      ['legacy_off', false],
    ]);
    expect(back.teams.filter((x) => x.key !== 'front_office').flatMap((x) => x.scenarios)).toEqual([]);
  });

  it("the Clinical team's first reply is the clinical target", async () => {
    const { t, adminCookie } = await setup();
    createTeam(t.db, { key: 'front_office', name: 'Front Office' });
    createTeam(t.db, { key: 'billing', name: 'Billing' });
    createTeam(t.db, { key: 'clinical', name: 'Clinical' });
    const targets: PromiseTargets = { ...DEFAULT_PROMISE_TARGETS, first_reply: { minutes: 12 }, clinical_first_reply: { minutes: 45 } };
    setPromiseTargets(t.db, targets);

    const body = await board(adminCookie);

    expect(Object.fromEntries(body.teams.map((x) => [x.key, x.first_reply]))).toEqual({
      billing: { minutes: 12 },
      clinical: { minutes: 45 },
      front_office: { minutes: 12 },
    });
  });

  it('logs the route, the status and the time, and nothing the board holds', async () => {
    const logs = captureLogger();
    t = await buildTestApp({ log: logs.log });
    const admin = seedAgent(t.db, { first_name: 'Zeta', last_name: 'Quillfeather', role: 'admin' });
    const cookie = authCookie(t.app, t.db, { kind: 'staff', staff_id: admin.id, role: 'admin' });
    const wing = createTeam(t.db, { key: 'front_office', name: 'Marigold Wing' });
    setTeamMembers(t.db, wing.id, [{ staff_id: admin.id, is_lead: true }]);
    scenario('lantern_hours', 'Lantern hours', 'front_office');

    expect((await board(cookie)).teams[0]?.name).toBe('Marigold Wing');

    const own = logs.lines().filter((l) => l.route === 'GET /api/routing');
    expect(own).toHaveLength(1);
    const { reqId: _reqId, level: _level, time: _time, pid: _pid, hostname: _hostname, msg: _msg, ...fields } = own[0]!;
    expect(Object.keys(fields).sort()).toEqual(['ms', 'route', 'status']);
    expect(fields.status).toBe(200);
    for (const held of ['Marigold', 'Zeta', 'Quillfeather', 'Lantern', 'front_office', 'lantern_hours']) {
      expect(logs.text(), held).not.toContain(held);
    }
  });
});
