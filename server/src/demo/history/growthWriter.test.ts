import { afterEach, describe, expect, it } from 'vitest';
import { seedAgent, tmpDb, type TmpDb } from '../../../test/helpers.js';
import { createTeam } from '../../conversations/teams.js';
import { seedForms } from '../../forms/seed.js';
import { createIntegration } from '../../integrations/store.js';
import type { Db } from '../../db/core.js';
import { fakeContext } from './fake-context.js';
import { executeDay, HistoryWriteError } from './execute.js';
import { instantAt } from './plan.js';
import type { HistoryAction, HistoryContext } from './types.js';

// The writer's Growth cases (FD-102): the growth tables' rows are flagged, their keys come from the episode, and an
// intake (an ad lead, a form) runs on the thread its `open` made. A real database, no mocks: the writer calls FD-73's
// receiveAdLead and the same core writes as FD-69's takeSubmission.

let tmp: TmpDb | null = null;
afterEach(() => {
  tmp?.cleanup();
  tmp = null;
});

const DAY = '2026-11-09'; // a Monday
const at = (minute: number, second = 0): Date => instantAt(DAY, minute, second);
const count = (db: Db, sql: string, ...args: unknown[]): number => db.prepare(sql).pluck().get(...args) as number;
const UTM = { utm_source: 'meta', utm_medium: 'paid_social', utm_campaign: 'mr_abcdefghij' };

describe('the writer, for the growth tables', () => {
  it('the writer flags each growth row, fills its keys from the episode, and finds the thread an intake runs on', () => {
    tmp = tmpDb();
    const { db } = tmp;
    createTeam(db, { key: 'front_office', name: 'Front Office' });
    createTeam(db, { key: 'billing', name: 'Billing' });
    seedForms(db);
    const staff = seedAgent(db, { first_name: 'Quill', last_name: 'Invented' }).id;
    const connector = createIntegration(db, { kind: 'connector', provider: 'mcp', role: 'ads', name: 'Ads (test)', config: { url: 'http://127.0.0.1:9/mcp/ads' } }).id;
    const formId = (key: string): number => count(db, 'SELECT id FROM site_forms WHERE key = ?', key);
    const ctx: HistoryContext = {
      ...fakeContext({ patients: 5 }),
      growth: { pages: [], forms: [], ads: { connector_id: connector, campaigns: [], spend: {} }, low_reviews: [], social_accounts: [], automations: [], standing: new Set() },
    };

    const PHONES = { lead: '+16025550150', form: '+16025550151', team: '+16025550152', ops: '+16025550153', rows: '+16025550154' };
    const open = (episode: string, minute: number, address: string): HistoryAction => ({ at: at(minute), episode, kind: 'open', channel: 'sms', address, patient_id: null });
    const actions: HistoryAction[] = [
      // an ad lead on its own thread, texted by the assistant a few seconds later
      open('lead', 480, PHONES.lead),
      { at: at(481), episode: 'lead', kind: 'ad_lead', lead: { id: 'lead_hist00001', campaign_id: 'ad_0004', platform: 'meta', created_at: at(481).toISOString(), first_name: 'Fern', phone: PHONES.lead, locale: 'en' } },
      { at: at(481, 20), episode: 'lead', kind: 'answered', lead_texted: true },
      // an assistant form, with utm, and a team form without
      open('form', 490, PHONES.form),
      { at: at(491), episode: 'form', kind: 'form', form_id: formId('new-patient'), name: 'Ivy R.', page_id: 2, utm: UTM, status: 'texted' },
      { at: at(491, 30), episode: 'form', kind: 'answered' },
      open('team', 500, PHONES.team),
      { at: at(501), episode: 'team', kind: 'form', form_id: formId('insurance-check'), name: 'Moss T.', page_id: null, utm: null, status: 'with_team' },
      { at: at(520), episode: 'team', kind: 'answered' },
      // an operations item beside the thread, resolved by its staff member
      open('ops', 510, PHONES.ops),
      { at: at(511), episode: 'ops', kind: 'operations', ops_type: 'review_followup', ops_ref: 'review_followup:7', title: 'Private follow-up · 2★ Google review', payload: { review_id: 7 }, priority: 'high', team_key: 'front_office', note: 'Reach out by phone.', patient_id: 'pat_0001', actor: { kind: 'staff', id: staff } },
      { at: at(530), episode: 'ops', kind: 'resolve', actor: { kind: 'staff', id: staff }, item: true },
      // every growth table's row, on one thread
      open('rows', 540, PHONES.rows),
      { at: at(541), episode: 'rows', kind: 'row', table: 'site_daily', values: { day: DAY, page_id: 0, views: 40, visitors: 17, chats: 1, bookings: 1, forms: 1 } },
      { at: at(541, 1), episode: 'rows', kind: 'row', table: 'site_daily', values: { day: DAY, page_id: 0, views: 99, visitors: 99, chats: 9, bookings: 9, forms: 9 } },
      { at: at(542), episode: 'rows', kind: 'row', table: 'booking_holds', values: { public_id: 'bh_hist_0001', state: 'booked', source: 'site', type: 'prophy', date: '2026-11-12', start: '09:00', end: '10:00', provider_id: 'prov_1', lang: 'en', appointment_id: 'appt_0001', expires_at: at(552).toISOString(), closed_at: at(543).toISOString() } },
      { at: at(542, 1), episode: 'rows', kind: 'row', table: 'attributions', values: { source: 'booking', page_id: 2, ...UTM } },
      { at: at(542, 2), episode: 'rows', kind: 'row', table: 'web_requests', values: { kind: 'booking', state: 'answered', answered_at: at(542, 30).toISOString() } },
      { at: at(542, 3), episode: 'rows', kind: 'row', table: 'form_submissions', values: { form_id: formId('contact'), display_name: 'Cedar P.', status: 'texted', page_id: null } },
      { at: at(542, 4), episode: 'rows', kind: 'row', table: 'ad_leads', values: { connector_id: connector, external_id: 'lead_hist00002', campaign_id: 'ad_0005', platform: 'meta', state: 'texted', received_at: at(542, 4).toISOString(), attempts: 1, locale: 'es' } },
      { at: at(543), episode: 'rows', kind: 'row', table: 'content_items', values: { type: 'social_post', title: 'Invented tip', body: 'Floss daily.', status: 'published', source: 'history', published_at: at(543).toISOString() } },
      { at: at(543, 1), episode: 'rows', kind: 'row', table: 'social_posts', values: { account_id: 'acct_invented', state: 'published', post_id: 'hist_0001', url: 'https://social.example/hist_0001' } },
      { at: at(543, 2), episode: 'rows', kind: 'row', table: 'content_automation_runs', values: { automation: 'weekly_tip', source_ref: '2026-W46' } },
      { at: at(543, 3), episode: 'rows', kind: 'row', table: 'content_automation_runs', values: { automation: 'closure_notice', source_ref: 'closure:2026-11-26', item_id: null } },
      { at: at(544), episode: 'rows', kind: 'row', table: 'social_threads', values: { account_id: 'acct_invented', kind: 'dm', external_ref: 'hist_user_1', post_id: null, author_name: 'Moss' } },
    ];

    const counts = db.transaction(() => executeDay(db, ctx, DAY, actions)).immediate();

    // Every growth row is flagged: none is left at 0
    for (const t of ['site_daily', 'attributions', 'booking_holds', 'web_requests', 'form_submissions', 'ad_leads', 'content_items', 'social_posts', 'content_automation_runs']) {
      expect(count(db, `SELECT COUNT(*) FROM ${t} WHERE demo = 0`), `${t} unflagged`).toBe(0);
    }
    // ...and every thread and operations item the run made, so nothing live-looking is left
    expect(count(db, 'SELECT COUNT(*) FROM conversations WHERE demo = 0')).toBe(0);
    expect(count(db, "SELECT COUNT(*) FROM conversations WHERE kind = 'patient' AND demo = 1")).toBe(5);

    // The intakes ran on their own threads: the lead and the forms hold the conversation their `open` made, and none was made twice
    const thread = (address: string): number => count(db, "SELECT id FROM conversations WHERE kind = 'patient' AND address = ?", address);
    const lead = db.prepare('SELECT * FROM ad_leads WHERE external_id = ?').get('lead_hist00001') as Record<string, unknown>;
    expect(lead).toMatchObject({ connector_id: connector, state: 'texted', attempts: 1, conversation_id: thread(PHONES.lead), demo: 1, greeting_name: 'Fern' });
    expect(lead.texted_at).toBe(at(481, 20).toISOString());
    expect(lead.received_at).toBe(at(481).toISOString());
    const subs = db.prepare('SELECT * FROM form_submissions ORDER BY id').all() as Record<string, unknown>[];
    expect(subs.map((s) => [s.display_name, s.status, s.conversation_id, s.page_id, s.created_at])).toEqual([
      ['Ivy R.', 'texted', thread(PHONES.form), 2, at(491).toISOString()],
      ['Moss T.', 'with_team', thread(PHONES.team), null, at(501).toISOString()],
      ['Cedar P.', 'texted', thread(PHONES.rows), null, at(542, 3).toISOString()],
    ]);
    // The form's own writes, as takeSubmission makes them: the note, the event, the team, the assistant off for a team form
    const eventsOn = (id: number): { type: string; detail: string }[] => db.prepare("SELECT type, detail FROM conversation_events WHERE conversation_id = ? AND type = 'lead_received'").all(id) as { type: string; detail: string }[];
    expect(eventsOn(thread(PHONES.form)).map((e) => JSON.parse(e.detail))).toEqual([{ source: 'form', form: 'new-patient' }]);
    expect(eventsOn(thread(PHONES.lead)).map((e) => JSON.parse(e.detail))).toEqual([{ source: 'ad', lead: lead.id }]);
    expect(count(db, "SELECT COUNT(*) FROM conversation_messages WHERE conversation_id = ? AND author_kind = 'system' AND body LIKE 'Website form · New patient intake%'", thread(PHONES.form))).toBe(1);
    expect(count(db, 'SELECT COUNT(*) FROM conversations c JOIN teams t ON t.id = c.team_id WHERE c.id = ? AND t.key = ?', thread(PHONES.form), 'front_office')).toBe(1);
    expect(count(db, 'SELECT COUNT(*) FROM conversations c JOIN teams t ON t.id = c.team_id WHERE c.id = ? AND t.key = ?', thread(PHONES.team), 'billing')).toBe(1);
    expect(count(db, 'SELECT assistant FROM conversations WHERE id = ?', thread(PHONES.team))).toBe('off');
    expect(count(db, 'SELECT assistant FROM conversations WHERE id = ?', thread(PHONES.form))).not.toBe('off');

    // The web requests: the lead's and the forms' were answered at the time of `answered`; one a row made keeps its own fields
    const requests = db.prepare('SELECT kind, conversation_id, state, created_at, answered_at FROM web_requests ORDER BY id').all();
    expect(requests).toEqual([
      { kind: 'ad_lead', conversation_id: thread(PHONES.lead), state: 'answered', created_at: at(481).toISOString(), answered_at: at(481, 20).toISOString() },
      { kind: 'form', conversation_id: thread(PHONES.form), state: 'answered', created_at: at(491).toISOString(), answered_at: at(491, 30).toISOString() },
      { kind: 'form', conversation_id: thread(PHONES.team), state: 'answered', created_at: at(501).toISOString(), answered_at: at(520).toISOString() },
      { kind: 'booking', conversation_id: thread(PHONES.rows), state: 'answered', created_at: at(542, 2).toISOString(), answered_at: at(542, 30).toISOString() },
    ]);
    // A row made by a `row` action takes the episode's latest request
    const requestOf = (kind: string, address: string): number => count(db, 'SELECT id FROM web_requests WHERE kind = ? AND conversation_id = ?', kind, thread(address));
    expect(count(db, "SELECT web_request_id FROM form_submissions WHERE display_name = 'Cedar P.'")).toBe(requestOf('booking', PHONES.rows));
    expect(count(db, "SELECT web_request_id FROM ad_leads WHERE external_id = 'lead_hist00002'")).toBe(requestOf('booking', PHONES.rows));
    expect(count(db, "SELECT web_request_id FROM ad_leads WHERE external_id = 'lead_hist00001'")).toBe(requestOf('ad_lead', PHONES.lead));

    // Attributions: the lead's, the form's with utm (none for the team form) and the booking's, each ref from the episode's own row
    const hold = count(db, "SELECT id FROM booking_holds WHERE public_id = 'bh_hist_0001'");
    const attributions = db.prepare('SELECT source, conversation_id, ref, page_id, utm_source, utm_medium, utm_campaign FROM attributions ORDER BY id').all();
    expect(attributions).toEqual([
      { source: 'ad_lead', conversation_id: thread(PHONES.lead), ref: String(lead.id), page_id: null, utm_source: 'meta', utm_medium: 'lead_form', utm_campaign: 'ad_0004' },
      { source: 'form', conversation_id: thread(PHONES.form), ref: String(subs[0]?.id), page_id: 2, ...UTM },
      { source: 'booking', conversation_id: thread(PHONES.rows), ref: String(hold), page_id: 2, ...UTM },
    ]);
    expect(count(db, "SELECT conversation_id FROM booking_holds WHERE public_id = 'bh_hist_0001'")).toBe(thread(PHONES.rows));

    // site_daily: the first row is written, a second for the same day and page is left alone and counted
    expect(db.prepare('SELECT day, page_id, views, visitors, chats, bookings, forms, demo FROM site_daily').all()).toEqual([{ day: DAY, page_id: 0, views: 40, visitors: 17, chats: 1, bookings: 1, forms: 1, demo: 1 }]);

    // The content item, and the rows that hang on it: the item id is the episode's unless the row says null
    const item = count(db, 'SELECT id FROM content_items');
    expect(db.prepare('SELECT item_id, account_id, state, post_id FROM social_posts').all()).toEqual([{ item_id: item, account_id: 'acct_invented', state: 'published', post_id: 'hist_0001' }]);
    expect(db.prepare('SELECT automation, item_id FROM content_automation_runs ORDER BY automation').all()).toEqual([
      { automation: 'closure_notice', item_id: null },
      { automation: 'weekly_tip', item_id: item },
    ]);
    // The row's own stamps come from `at` when the planner gives none
    expect(db.prepare('SELECT created_at, updated_at FROM content_items').get()).toEqual({ created_at: at(543).toISOString(), updated_at: at(543).toISOString() });
    // social_threads has no flag: it hangs on its episode's flagged conversation
    expect(db.prepare('SELECT conversation_id, account_id, kind, external_ref, author_name FROM social_threads').all()).toEqual([
      { conversation_id: thread(PHONES.rows), account_id: 'acct_invented', kind: 'dm', external_ref: 'hist_user_1', author_name: 'Moss' },
    ]);

    // The operations item: its own flagged conversation, on its team, with the note and the patient, resolved by the staff member
    const op = db.prepare("SELECT id, status, priority, patient_id, demo, title, ops_ref FROM conversations WHERE kind = 'operations'").all() as { id: number; status: string; priority: string; patient_id: string; demo: number; title: string; ops_ref: string }[];
    expect(op).toEqual([{ id: op[0]?.id, status: 'resolved', priority: 'high', patient_id: 'pat_0001', demo: 1, title: 'Private follow-up · 2★ Google review', ops_ref: 'review_followup:7' }]);
    expect(count(db, "SELECT COUNT(*) FROM conversation_messages WHERE conversation_id = ? AND body = 'Reach out by phone.'", op[0]?.id)).toBe(1);
    expect(count(db, "SELECT COUNT(*) FROM conversation_events WHERE conversation_id = ? AND type = 'status' AND actor_kind = 'staff' AND actor_id = ?", op[0]?.id, staff)).toBeGreaterThan(0);
    // ...and the item's own thread beside it stays open: only `item: true` resolved the item
    expect(count(db, 'SELECT status FROM conversations WHERE id = ?', thread(PHONES.ops))).toBe('open');

    // Every flagged row is counted
    expect(counts).toMatchObject({
      conversations: 5,
      site_daily: 1,
      site_daily_kept: 1,
      attributions: 3,
      booking_holds: 1,
      web_requests: 4,
      form_submissions: 3,
      ad_leads: 2,
      content_items: 1,
      social_posts: 1,
      content_automation_runs: 2,
      social_threads: 1,
      operations: 1,
    });
  });

  it('an intake with no thread, or twice for one lead, writes nothing', () => {
    tmp = tmpDb();
    const { db } = tmp;
    createTeam(db, { key: 'front_office', name: 'Front Office' });
    const connector = createIntegration(db, { kind: 'connector', provider: 'mcp', role: 'ads', name: 'Ads (test)', config: { url: 'http://127.0.0.1:9/mcp/ads' } }).id;
    const ctx: HistoryContext = { ...fakeContext({ patients: 5 }), growth: { pages: [], forms: [], ads: { connector_id: connector, campaigns: [], spend: {} }, low_reviews: [], social_accounts: [], automations: [], standing: new Set() } };
    const lead = { id: 'lead_hist00009', campaign_id: 'ad_0004', platform: 'meta' as const, created_at: at(481).toISOString(), first_name: 'Fern', phone: '+16025550160', locale: 'en' as const };
    const run = (actions: HistoryAction[]): unknown => {
      try {
        db.transaction(() => executeDay(db, ctx, DAY, actions)).immediate();
        return null;
      } catch (err) {
        return err instanceof HistoryWriteError ? err.code : err;
      }
    };
    // No `open` first: the lead would make an unflagged thread, so the writer refuses before it writes
    expect(run([{ at: at(481), episode: 'a', kind: 'ad_lead', lead }])).toBe('no_conversation');
    // The same lead twice: its second is the platform's duplicate, which is not ours to flag
    const open: HistoryAction = { at: at(480), episode: 'a', kind: 'open', channel: 'sms', address: '+16025550160', patient_id: null };
    expect(run([open, { at: at(481), episode: 'a', kind: 'ad_lead', lead }, { at: at(482), episode: 'a', kind: 'ad_lead', lead }])).toBe('bad_value');
    // Nothing of either run is left
    for (const t of ['conversations', 'ad_leads', 'web_requests', 'attributions']) expect(count(db, `SELECT COUNT(*) FROM ${t}`), t).toBe(0);
  });

  it("a note and a triage are the comment handler's own writes: the assistant off, the team and priority set, the note kept, and a staff text approves the draft", () => {
    tmp = tmpDb();
    const { db } = tmp;
    createTeam(db, { key: 'front_office', name: 'Front Office' });
    const staff = seedAgent(db, { first_name: 'Quill', last_name: 'Invented' }).id;
    const ctx = fakeContext({ patients: 5 });
    const address = 'cm:acct_invented:hist_c0000001';
    const who = { kind: 'staff' as const, id: staff };
    const actions: HistoryAction[] = [
      { at: at(600), episode: 'c', kind: 'inbound', channel: 'social', address, patient_id: null, text: 'A comment written for a test.' },
      { at: at(600), episode: 'c', kind: 'triage', assistant: 'off', team_key: 'front_office', actor: { kind: 'system' } },
      { at: at(600, 1), episode: 'c', kind: 'triage', priority: 'high', actor: { kind: 'system' } },
      { at: at(600, 1), episode: 'c', kind: 'note', text: 'A note written for a test.', actor: { kind: 'system' } },
      { at: at(600, 2), episode: 'c', kind: 'draft', text: 'A draft written for a test.', approve_by: staff },
      { at: at(605), episode: 'c', kind: 'outbound', author: who, text: 'A draft written for a test.' },
      { at: at(606), episode: 'c', kind: 'resolve', actor: who },
    ];
    db.transaction(() => executeDay(db, ctx, DAY, actions)).immediate();
    const team = count(db, "SELECT id FROM teams WHERE key = 'front_office'");
    expect(db.prepare('SELECT status, assistant, team_id, priority, demo FROM conversations').all()).toEqual([{ status: 'resolved', assistant: 'off', team_id: team, priority: 'high', demo: 1 }]);
    const messages = db.prepare('SELECT kind, direction, author_kind, body, draft_state FROM conversation_messages ORDER BY id').all();
    expect(messages).toEqual([
      { kind: 'message', direction: 'in', author_kind: 'patient', body: 'A comment written for a test.', draft_state: null },
      { kind: 'note', direction: 'internal', author_kind: 'system', body: 'A note written for a test.', draft_state: null },
      { kind: 'draft', direction: 'internal', author_kind: 'assistant', body: 'A draft written for a test.', draft_state: 'sent' },
      { kind: 'message', direction: 'out', author_kind: 'staff', body: 'A draft written for a test.', draft_state: null },
    ]);
  });
});
