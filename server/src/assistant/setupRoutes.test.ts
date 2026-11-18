import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, captureLogger, freezeClock, seedAgent, type TestApp } from '../../test/helpers.js';
import { PERSONA_LIMITS, SETUP_ROUTES, type AssistantSettings, type PersonaInput, type PracticeProfile, type SetupScore } from '../contracts.js';
import { DEFAULT_PRACTICE_PROFILE, getPracticeProfile } from '../practice/profile.js';
import { ATLANTIC_ASSISTANT } from '../seed/atlanticSetup.js';
import { DEFAULT_ASSISTANT_SETTINGS, getAssistantSettings, saveAssistantSettings } from './settings.js';

let t: TestApp | undefined;
let unfreeze: (() => void) | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
  unfreeze?.();
  unfreeze = undefined;
});

async function setup(overrides: Parameters<typeof buildTestApp>[0] = {}) {
  // Written once, before anything is stamped: the rows below carry no fixed times of their own.
  unfreeze = freezeClock('2026-11-10T17:00:00.000Z');
  t = await buildTestApp(overrides);
  const admin = seedAgent(t.db, { first_name: 'Oriel', last_name: 'Quast', role: 'admin' });
  const member = seedAgent(t.db, { first_name: 'Pell', last_name: 'Ruddock', role: 'staff' });
  return {
    t,
    owner: authCookie(t.app, t.db, { kind: 'owner' }),
    adminCookie: authCookie(t.app, t.db, { kind: 'staff', staff_id: admin.id, role: 'admin' }),
    memberCookie: authCookie(t.app, t.db, { kind: 'staff', staff_id: member.id, role: 'staff' }),
  };
}

const persona = (over: Partial<PersonaInput> = {}): PersonaInput => {
  const { languages: _languages, ...rest } = structuredClone(DEFAULT_ASSISTANT_SETTINGS);
  return { ...rest, ...over };
};
const body = (over: Partial<PersonaInput> = {}): PersonaInput => ({
  ...persona(),
  name: 'Cedar Dental virtual assistant',
  greetings: {
    text: "Hi, this is Cedar Dental's virtual assistant. I can book or move a visit.",
    chat: "Hi! I'm Cedar Dental's virtual assistant.",
    after_hours: "We're closed right now. Someone will follow up when we open.",
  },
  ...over,
});
const greetings = (over: Partial<PersonaInput['greetings']>): PersonaInput['greetings'] => ({ ...body().greetings, ...over });
/** `text` padded with "a" to exactly `length` characters. */
const padded = (text: string, length: number): string => text + 'a'.repeat(length - text.length);

const putPersona = (cookie: string | undefined, payload: unknown) =>
  t!.app.inject({ method: 'PUT', url: '/api/assistant/settings', headers: cookie ? { cookie } : {}, payload: payload as object });
const putProfile = (cookie: string | undefined, payload: unknown) =>
  t!.app.inject({ method: 'PUT', url: '/api/practice/profile', headers: cookie ? { cookie } : {}, payload: payload as object });
const get = (cookie: string | undefined, url: string) => t!.app.inject({ method: 'GET', url, headers: cookie ? { cookie } : {} });
const auditRows = () =>
  t!.db.prepare("SELECT action, actor_kind, actor_id, target_kind, target_id, detail FROM audit_log WHERE action = 'settings.change' ORDER BY id").all() as {
    action: string;
    actor_kind: string;
    actor_id: number | null;
    target_kind: string | null;
    target_id: string | null;
    detail: string;
  }[];
const message = (res: { json(): unknown }): string => (res.json() as { message?: string }).message ?? '';
const errorCode = (res: { json(): unknown }): string => (res.json() as { error?: string }).error ?? '';

const profile = (over: Partial<PracticeProfile> = {}): PracticeProfile => ({ ...structuredClone(DEFAULT_PRACTICE_PROFILE), ...over });

describe('the setup routes', () => {
  it('lists the six routes', () => {
    expect([...SETUP_ROUTES]).toEqual([
      'GET /api/assistant/settings',
      'PUT /api/assistant/settings',
      'GET /api/practice/profile',
      'PUT /api/practice/profile',
      'GET /api/assistant/setup-score',
      'GET /api/setup/checklist',
    ]);
  });

  it('persona and profile are readable by anyone and writable by admins', async () => {
    const { adminCookie, memberCookie, owner } = await setup();
    const reads = ['/api/assistant/settings', '/api/practice/profile', '/api/assistant/setup-score'];

    for (const url of reads) expect((await get(undefined, url)).statusCode, `signed out ${url}`).toBe(401);
    expect((await putPersona(undefined, body())).statusCode).toBe(401);
    expect((await putProfile(undefined, profile())).statusCode).toBe(401);

    for (const [who, cookie] of [['staff', memberCookie], ['admin', adminCookie], ['owner', owner]] as const) {
      for (const url of reads) expect((await get(cookie, url)).statusCode, `${who} ${url}`).toBe(200);
    }
    expect((await get(memberCookie, '/api/assistant/settings')).json()).toEqual({ settings: DEFAULT_ASSISTANT_SETTINGS });
    expect((await get(memberCookie, '/api/practice/profile')).json()).toEqual({ profile: DEFAULT_PRACTICE_PROFILE });
    const score = (await get(memberCookie, '/api/assistant/setup-score')).json() as SetupScore;
    expect(score.max).toBe(100);
    expect(score.checks.map((c) => c.id)).toContain('prove');

    // Staff write nothing: refused, nothing stored, nothing audited.
    const before = t!.db.prepare('SELECT key, value FROM settings ORDER BY key').all();
    expect((await putPersona(memberCookie, body())).statusCode).toBe(403);
    expect((await putProfile(memberCookie, profile({ name: 'Cedar Dental' }))).statusCode).toBe(403);
    expect(t!.db.prepare('SELECT key, value FROM settings ORDER BY key').all()).toEqual(before);
    expect(auditRows()).toEqual([]);

    // The owner and a staff admin both can.
    const saved = await putPersona(adminCookie, body());
    expect(saved.statusCode).toBe(200);
    expect((saved.json() as { settings: AssistantSettings }).settings).toEqual({ ...body(), languages: ['en'] });
    expect(getAssistantSettings(t!.db).name).toBe('Cedar Dental virtual assistant');
    expect((await putPersona(owner, body({ human_name: 'Rowan' }))).statusCode).toBe(200);
    expect(getAssistantSettings(t!.db).human_name).toBe('Rowan');
    const profileSaved = await putProfile(adminCookie, profile({ name: 'Cedar Dental' }));
    expect(profileSaved.statusCode).toBe(200);
    expect((profileSaved.json() as { profile: PracticeProfile }).profile.name).toBe('Cedar Dental');
    expect(getPracticeProfile(t!.db).name).toBe('Cedar Dental');
  });

  it('the persona limits hold at their edges', async () => {
    const { adminCookie } = await setup();
    const say = "Hi, I'm the virtual assistant. ";
    const cases: { field: string; at: (n: number) => PersonaInput; empty: PersonaInput; limit: number }[] = [
      { field: 'name', at: (n) => body({ name: 'a'.repeat(n) }), empty: body({ name: '' }), limit: PERSONA_LIMITS.name },
      { field: 'job', at: (n) => body({ job: 'a'.repeat(n) }), empty: body({ job: ' ' }), limit: PERSONA_LIMITS.job },
      { field: 'human_name', at: (n) => body({ human_name: 'a'.repeat(n) }), empty: body({ human_name: '' }), limit: PERSONA_LIMITS.human_name },
      { field: 'greetings.text', at: (n) => body({ greetings: greetings({ text: padded(say, n) }) }), empty: body({ greetings: greetings({ text: '' }) }), limit: PERSONA_LIMITS.text },
      { field: 'greetings.chat', at: (n) => body({ greetings: greetings({ chat: padded(say, n) }) }), empty: body({ greetings: greetings({ chat: '' }) }), limit: PERSONA_LIMITS.chat },
      {
        field: 'greetings.after_hours',
        at: (n) => body({ greetings: greetings({ after_hours: 'a'.repeat(n) }) }),
        empty: body({ greetings: greetings({ after_hours: '' }) }),
        limit: PERSONA_LIMITS.after_hours,
      },
      { field: 'guidelines.0', at: (n) => body({ guidelines: ['a'.repeat(n)] }), empty: body({ guidelines: [''] }), limit: PERSONA_LIMITS.guideline },
    ];
    // The limits themselves, as the contract states them.
    expect(PERSONA_LIMITS).toEqual({ name: 80, job: 200, guidelines: 8, guideline: 200, human_name: 60, text: 320, chat: 200, after_hours: 320 });
    for (const c of cases) {
      const ok = await putPersona(adminCookie, c.at(c.limit));
      expect(ok.statusCode, `${c.field} at ${c.limit}: ${message(ok)}`).toBe(200);
      const over = await putPersona(adminCookie, c.at(c.limit + 1));
      expect(over.statusCode, `${c.field} at ${c.limit + 1}`).toBe(400);
      expect(errorCode(over)).toBe('invalid_request');
      expect(message(over), c.field).toBe(`invalid: ${c.field}`);
      // An empty (or all-space) value is refused too.
      const empty = await putPersona(adminCookie, c.empty);
      expect([empty.statusCode, message(empty)], `${c.field} empty`).toEqual([400, `invalid: ${c.field}`]);
    }
    // 1 to 8 guidelines
    expect((await putPersona(adminCookie, body({ guidelines: Array.from({ length: 8 }, (_, i) => `Rule ${i}.`) }))).statusCode).toBe(200);
    const nine = await putPersona(adminCookie, body({ guidelines: Array.from({ length: 9 }, (_, i) => `Rule ${i}.`) }));
    expect(nine.statusCode).toBe(400);
    expect(message(nine)).toBe('invalid: guidelines');
    expect((await putPersona(adminCookie, body({ guidelines: [] }))).statusCode).toBe(400);
    expect((await putPersona(adminCookie, body({ name: '   ' }))).statusCode).toBe(400);
  });

  it('greetings must say virtual assistant and pass the outbound checks', async () => {
    const { adminCookie } = await setup();

    // The text and the chat greeting must say it; the after-hours one need not. Each refusal names its field.
    const noText = await putPersona(adminCookie, body({ greetings: greetings({ text: 'Hi, this is the practice.' }) }));
    expect(noText.statusCode).toBe(400);
    expect(errorCode(noText)).toBe('greeting_disclosure');
    expect(message(noText)).toBe('greetings.text');
    const noChat = await putPersona(adminCookie, body({ greetings: greetings({ chat: 'Hi there!' }) }));
    expect([noChat.statusCode, errorCode(noChat), message(noChat)]).toEqual([400, 'greeting_disclosure', 'greetings.chat']);
    const neither = await putPersona(adminCookie, body({ greetings: greetings({ text: 'Hi.', chat: 'Hello.' }) }));
    expect([errorCode(neither), message(neither)]).toEqual(['greeting_disclosure', 'greetings.text, greetings.chat']);
    expect(getAssistantSettings(t!.db).name).toBe(DEFAULT_ASSISTANT_SETTINGS.name);
    expect((await putPersona(adminCookie, body({ greetings: greetings({ after_hours: 'We are closed.' }) }))).statusCode).toBe(200);

    // Case-folded: any capitals pass.
    const shouted = await putPersona(
      adminCookie,
      body({ greetings: greetings({ text: "Hi, this is Cedar's Virtual Assistant.", chat: "HI! I'M CEDAR'S VIRTUAL ASSISTANT." }) }),
    );
    expect(shouted.statusCode).toBe(200);

    // The outbound checks: a price in any greeting is held, naming the field and the check, never the words.
    const price = await putPersona(adminCookie, body({ greetings: greetings({ after_hours: 'We are closed. A cleaning costs $50 with us.' }) }));
    expect([price.statusCode, errorCode(price), message(price)]).toEqual([400, 'greeting_unsafe', 'greetings.after_hours: amount']);
    expect(price.body).not.toContain('$50');
    expect(price.body).not.toContain('cleaning');
    const priceInText = await putPersona(adminCookie, body({ greetings: greetings({ text: "Hi, this is Cedar's virtual assistant. A visit costs $90." }) }));
    expect(message(priceInText)).toBe('greetings.text: amount');
    // A disclosure failure is reported before the outbound checks.
    const both = await putPersona(adminCookie, body({ greetings: greetings({ text: 'A visit costs $90.' }) }));
    expect(errorCode(both)).toBe('greeting_disclosure');

    // The person-claim check runs with the NEW human name: "Rowan here" is the assistant speaking as Rowan.
    const speaksAs = (name: string) =>
      body({ human_name: name, greetings: greetings({ chat: "Hi, I'm the practice's virtual assistant. Rowan here, how can I help?" }) });
    const claim = await putPersona(adminCookie, speaksAs('Rowan'));
    expect([claim.statusCode, errorCode(claim), message(claim)]).toEqual([400, 'greeting_unsafe', 'greetings.chat: impersonation']);
    // The same greeting is fine when the human contact is someone else, whatever the stored name is.
    expect(getAssistantSettings(t!.db).human_name).toBe('Dana');
    expect((await putPersona(adminCookie, speaksAs('Quill'))).statusCode).toBe(200);
    // And a stored name no longer matters once it is replaced: Quill is stored now, "Rowan here" still passes
    // under Quill, while the old default's name is free to be spoken as.
    expect(getAssistantSettings(t!.db).human_name).toBe('Quill');
    const oldName = body({ human_name: 'Rowan', greetings: greetings({ chat: "Hi, I'm the practice's virtual assistant. Quill here, how can I help?" }) });
    expect((await putPersona(adminCookie, oldName)).statusCode).toBe(200);
  });

  it("the Atlantic seed's persona and greetings pass these rules unchanged", async () => {
    const { adminCookie } = await setup();
    // The languages and the Spanish greetings are not this form's: they stay as stored (FD-164).
    const { languages, greetings_es, ...seeded } = ATLANTIC_ASSISTANT;
    expect(languages).toEqual(['en', 'es']);
    expect(greetings_es).toBeDefined();
    const res = await putPersona(adminCookie, seeded);
    expect(res.statusCode, message(res)).toBe(200);
    expect((res.json() as { settings: AssistantSettings }).settings).toEqual({ ...seeded, languages: ['en'] });
  });

  it('saving the persona keeps the stored Spanish greetings (FD-164)', async () => {
    const { adminCookie } = await setup();
    const greetings_es = { text: 'Hola, soy el asistente virtual de la clínica.', after_hours: 'Cerramos por hoy.' };
    saveAssistantSettings(t!.db, { ...DEFAULT_ASSISTANT_SETTINGS, languages: ['en', 'es'], greetings_es });
    const ok = await putPersona(adminCookie, body({ name: 'Quill' }));
    expect(ok.statusCode, message(ok)).toBe(200);
    expect(getAssistantSettings(t!.db)).toMatchObject({ name: 'Quill', languages: ['en', 'es'], greetings_es });
  });

  it('languages cannot be changed here', async () => {
    const { adminCookie } = await setup();
    saveAssistantSettings(t!.db, { ...DEFAULT_ASSISTANT_SETTINGS, languages: ['en', 'es'] });

    // A body that carries them is refused whole, naming the field and nothing else of what was sent.
    const withLanguages = await putPersona(adminCookie, { ...body(), languages: ['es'] });
    expect([withLanguages.statusCode, errorCode(withLanguages), message(withLanguages)]).toEqual([400, 'invalid_request', 'invalid: languages']);
    const unknown = await putPersona(adminCookie, { ...body(), zz_marigold: 1 });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.body).not.toContain('marigold');
    expect(getAssistantSettings(t!.db).name).toBe(DEFAULT_ASSISTANT_SETTINGS.name);

    // A valid body leaves the stored languages as they were.
    const ok = await putPersona(adminCookie, body());
    expect(ok.statusCode).toBe(200);
    expect((ok.json() as { settings: AssistantSettings }).settings.languages).toEqual(['en', 'es']);
    expect(getAssistantSettings(t!.db).languages).toEqual(['en', 'es']);
  });

  it('each save is audited by key in its transaction, never by value', async () => {
    const { adminCookie, owner } = await setup();
    const marker = { name: 'Quillfeather virtual assistant', human_name: 'Zephyrine' };
    expect((await putPersona(adminCookie, body(marker))).statusCode).toBe(200);
    const rows = auditRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: 'settings.change', actor_kind: 'staff', target_kind: null, target_id: null });
    expect(JSON.parse(rows[0]!.detail)).toEqual({ key: 'assistant' });
    // The same save again changes nothing, so it writes no row.
    expect((await putPersona(adminCookie, body(marker))).statusCode).toBe(200);
    expect(auditRows()).toHaveLength(1);
    // A refused save writes neither the setting nor a row.
    expect((await putPersona(adminCookie, body({ ...marker, name: 'Other virtual assistant', greetings: greetings({ text: 'Hi.' }) }))).statusCode).toBe(400);
    expect(getAssistantSettings(t!.db).name).toBe(marker.name);
    expect(auditRows()).toHaveLength(1);
    // A change by the owner is audited as the owner.
    expect((await putPersona(owner, body({ ...marker, job: 'A new job line.' }))).statusCode).toBe(200);
    expect(auditRows().map((r) => r.actor_kind)).toEqual(['staff', 'break_glass']);

    // The profile: by key, once per change.
    expect((await putProfile(adminCookie, profile({ name: 'Quillfeather Dental', holidays: ['2026-12-25'] }))).statusCode).toBe(200);
    const after = auditRows();
    expect(after).toHaveLength(3);
    expect(JSON.parse(after[2]!.detail)).toEqual({ key: 'practice_profile' });
    expect(after[2]).toMatchObject({ target_kind: null, target_id: null });
    expect((await putProfile(adminCookie, profile({ name: 'Quillfeather Dental', holidays: ['2026-12-25'] }))).statusCode).toBe(200);
    expect(auditRows()).toHaveLength(3);

    // No row holds a submitted value.
    const everything = JSON.stringify(t!.db.prepare('SELECT * FROM audit_log').all());
    for (const value of ['Quillfeather', 'Zephyrine', '2026-12-25', 'new job line']) expect(everything, value).not.toContain(value);
  });

  it('an invalid profile saves nothing', async () => {
    const { adminCookie } = await setup();
    const before = getPracticeProfile(t!.db);
    const bad = profile({
      name: 'Sneaky Dental',
      phone: 'SECRET-NOT-A-PHONE',
      address: { line1: '1 Example Way', city: 'Phoenix', state: 'Arizona', zip: '85004' },
    });
    const res = await putProfile(adminCookie, bad);
    expect(res.statusCode).toBe(400);
    expect(errorCode(res)).toBe('invalid_request');
    expect(message(res)).toBe('invalid: phone, address.state');
    for (const value of ['SECRET-NOT-A-PHONE', 'Sneaky', 'Arizona']) expect(res.body, value).not.toContain(value);
    expect(getPracticeProfile(t!.db)).toEqual(before);
    expect(t!.db.prepare("SELECT 1 FROM settings WHERE key = 'practice_profile'").get()).toBeUndefined();
    expect(auditRows()).toEqual([]);

    // Hours that close before they open, and a date that is not a date, are named by path.
    const hours = await putProfile(adminCookie, profile({ hours: { ...DEFAULT_PRACTICE_PROFILE.hours, mon: { open: '17:00', close: '09:00' } }, holidays: ['2026-02-30'] }));
    expect([hours.statusCode, message(hours)]).toEqual([400, 'invalid: hours.mon, holidays.0']);
    // Not an object at all.
    const empty = await putProfile(adminCookie, []);
    expect([empty.statusCode, errorCode(empty)]).toEqual([400, 'invalid_request']);
    expect(auditRows()).toEqual([]);
  });

  it('the score answers 200 when a check cannot be made', async () => {
    const logs = captureLogger();
    const { memberCookie } = await setup({
      log: logs.log,
      connectors: {
        forRole: () => {
          throw new Error('Marigold-connector-detail');
        },
        status: () => [],
        reload: () => {},
        close: async () => {},
      } as never,
    });
    const res = await get(memberCookie, '/api/assistant/setup-score');
    expect(res.statusCode).toBe(200);
    const score = res.json() as SetupScore;
    expect(score.checks.find((c) => c.id === 'dentrix')).toMatchObject({ done: false, detail: "Couldn't check" });
    expect(score.checks).toHaveLength(12);
    expect(logs.text()).not.toContain('Marigold');
  });

  it('logs carry no setting values', async () => {
    const logs = captureLogger();
    const { adminCookie, memberCookie } = await setup({ log: logs.log });
    const marker = { name: 'Quillfeather virtual assistant', job: 'Zephyr job line.', human_name: 'Zephyrine' };
    const values = ['Quillfeather', 'Zephyr', 'quill@example.com', '5550177', '1 Marigold Way', 'Wisteria'];

    expect((await get(memberCookie, '/api/assistant/settings')).statusCode).toBe(200);
    expect((await get(memberCookie, '/api/practice/profile')).statusCode).toBe(200);
    expect((await get(memberCookie, '/api/assistant/setup-score')).statusCode).toBe(200);
    expect((await putPersona(adminCookie, body(marker))).statusCode).toBe(200);
    expect((await putPersona(adminCookie, body({ ...marker, greetings: greetings({ text: 'Wisteria Hi.' }) }))).statusCode).toBe(400);
    const saved = profile({ name: 'Quillfeather Dental', phone: '+16025550177', email: 'quill@example.com', address: { line1: '1 Marigold Way', city: 'Phoenix', state: 'AZ', zip: '85004' } });
    expect((await putProfile(adminCookie, saved)).statusCode).toBe(200);
    expect((await putProfile(adminCookie, { ...saved, phone: 'Wisteria' })).statusCode).toBe(400);

    const own = logs.lines().filter((l) => typeof l.route === 'string' && /\/api\/(assistant|practice)\//.test(l.route));
    expect(own.map((l) => [l.route, l.status])).toEqual([
      ['GET /api/assistant/settings', 200],
      ['GET /api/practice/profile', 200],
      ['GET /api/assistant/setup-score', 200],
      ['PUT /api/assistant/settings', 200],
      ['PUT /api/assistant/settings', 400],
      ['PUT /api/practice/profile', 200],
      ['PUT /api/practice/profile', 400],
    ]);
    for (const line of own) {
      const { reqId: _reqId, level: _level, time: _time, pid: _pid, hostname: _hostname, msg: _msg, ...fields } = line;
      expect(Object.keys(fields).sort()).toEqual(['ms', 'route', 'status']);
    }
    for (const value of values) expect(logs.text(), value).not.toContain(value);
  });
});
