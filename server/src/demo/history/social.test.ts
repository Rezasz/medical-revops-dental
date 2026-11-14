import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PRACTICE_TIME_ZONE } from '../../contracts.js';
import { readablePhone } from '../../lib/phone.js';
import { localParts, type LocalDate } from '../../lib/time.js';
import { privateDraft, PRIVATE_NOTE, triageComment } from '../../social/comments.js';
import type { TmpDb } from '../../../test/helpers.js';
import { contentPart } from './content.js';
import { executeDay } from './execute.js';
import { PROFILE, byEpisode, planDay, threadOf, windowDays } from './fake-context.js';
import { growthContext, growthDb } from './fake-growth.js';
import { hoursOn, minuteOfDay } from './plan.js';
import { socialPart } from './social.js';
import type { HistoryAccount, HistoryAction, HistoryContext } from './types.js';

// The social part (FD-102 Part 3): resolved DM and comment threads on the routed accounts, and one comment with health details on
// FD-77's private path, over a context of invented data and through the real writer. Every bound is a literal of this test. The expected
// side is FD-77's own `triageComment` and texts, the content part's published posts, and the context's own accounts.

type Row = Extract<HistoryAction, { kind: 'row' }>;

const ACCOUNTS: HistoryAccount[] = [
  { id: 'acct_instagram', network: 'instagram', handle: '@invented.one', connected: true, route_inbox: true },
  { id: 'acct_facebook', network: 'facebook', handle: 'invented.one', connected: true, route_inbox: true },
  { id: 'acct_google_business', network: 'google_business', handle: 'invented.one', connected: true, route_inbox: false },
  { id: 'acct_tiktok', network: 'tiktok', handle: '@invented.one', connected: false, route_inbox: true },
];
const ROUTED = ['acct_facebook', 'acct_instagram'];
const make = (accounts: HistoryAccount[] = ACCOUNTS): HistoryContext => ({ ...growthContext({ free: 40, accounts }), profile: PROFILE });
const ctx = make();
const days = windowDays(ctx);
const planned = days.flatMap((day) => planDay(ctx, day, socialPart).map((a) => ({ day, a })));
const all = planned.map((p) => p.a);
const threads = [...byEpisode(all)].map(([id, list]) => ({ id, list }));
const dayOf = (at: Date): LocalDate => localParts(at, PRACTICE_TIME_ZONE).date;

/** History's own published posts: the content part's `social_posts` rows, with the time each went out. */
const posts = days.flatMap((day) => planDay(ctx, day, contentPart)).filter((a): a is Row => a.kind === 'row' && a.table === 'social_posts').map((a) => ({ id: a.values.post_id as string, account: a.values.account_id as string, at: a.at.getTime() }));

const rowOf = (list: HistoryAction[]): Row['values'] => (list.find((a): a is Row => a.kind === 'row' && a.table === 'social_threads') as Row).values;
const textOf = (list: HistoryAction[]): string => (list.find((a) => a.kind === 'inbound') as Extract<HistoryAction, { kind: 'inbound' }>).text;

let db: { tmp: TmpDb; ctx: HistoryContext } | null = null;
let breaches = 0;
beforeAll(() => {
  db = growthDb(make());
  const real = db.tmp.db;
  for (const day of windowDays(db.ctx)) breaches += real.transaction(() => executeDay(real, db!.ctx, day, planDay(db!.ctx, day, socialPart))).immediate().breaches;
}, 90_000);
afterAll(() => db?.tmp.cleanup());

describe('the social planner', () => {
  it('deterministic and flagged', () => {
    const again = make();
    for (const day of [days[0], days[30], days[70], days[90]] as LocalDate[]) expect(planDay(again, day, socialPart), day).toEqual(planDay(ctx, day, socialPart));
    // Planned alone, a day is what planning the days before it gave
    const alone = make();
    const d = days[60] as LocalDate;
    expect(planDay(alone, d, socialPart)).toEqual(planned.filter((p) => p.day === d).map((p) => p.a));
    expect(threads.length, 'threads planned').toBeGreaterThan(20);

    const real = (db as NonNullable<typeof db>).tmp.db;
    const n = (sql: string): number => real.prepare(sql).pluck().get() as number;
    expect(n('SELECT COUNT(*) FROM conversations'), 'conversations written').toBe(threads.length);
    expect(n('SELECT COUNT(*) FROM conversations WHERE demo = 0'), 'unflagged conversations').toBe(0);
    expect(n("SELECT COUNT(*) FROM conversations WHERE channel != 'social' OR kind != 'patient'"), 'conversations that are not social threads').toBe(0);
    // A social thread has no flag of its own: it hangs on its flagged conversation by its key
    expect(n('SELECT COUNT(*) FROM social_threads'), 'social threads').toBe(threads.length);
    expect(n('SELECT COUNT(*) FROM social_threads t JOIN conversations c ON c.id = t.conversation_id WHERE c.demo = 1'), 'social threads on a flagged conversation').toBe(threads.length);
    // The only row a thread plans is its social_threads row
    for (const a of all) if (a.kind === 'row') expect(a.table).toBe('social_threads');
  });

  it("resolved DM and comment threads, and one comment with health details handled as FD-77's private path, never hidden", () => {
    const real = (db as NonNullable<typeof db>).tmp.db;
    const phone = readablePhone(PROFILE.phone);
    const dms = threads.filter((t) => rowOf(t.list).kind === 'dm');
    const comments = threads.filter((t) => rowOf(t.list).kind === 'comment');
    expect(dms.length, 'DM threads').toBeGreaterThanOrEqual(8);
    expect(comments.length, 'comment threads').toBeGreaterThanOrEqual(8);

    for (const { id, list } of threads) {
      const first = list[0] as HistoryAction;
      const row = rowOf(list);
      // The thread begins with the author's message on the `social` channel, at the address FD-77's inbox makes: `dm:` or `cm:`, the account, the author's id or the comment's
      expect(first.kind, `${id} begins`).toBe('inbound');
      expect(threadOf(list)).toMatchObject({ channel: 'social', patient_id: null });
      expect(ROUTED, `${id} account`).toContain(row.account_id);
      expect(threadOf(list)?.address).toBe(`${row.kind === 'dm' ? 'dm' : 'cm'}:${row.account_id as string}:${row.external_ref as string}`);
      expect(row.external_ref).toMatch(/^hist_[a-z0-9]{6,}$/);
      expect(row.author_name, `${id} author`).toMatch(/^[A-Z][a-z]+ [A-Z]\.$/);
      expect(row.hidden ?? 0, `${id} hidden`).toBe(0);
      // Ends resolved, and was answered first: the assistant on a DM, a staff member approving the assistant's draft on a comment
      const resolve = list.filter((a) => a.kind === 'resolve');
      expect(resolve, `${id} resolved once`).toHaveLength(1);
      const answers = list.filter((a): a is Extract<HistoryAction, { kind: 'outbound' }> => a.kind === 'outbound');
      expect(answers.length, `${id} answered`).toBeGreaterThanOrEqual(1);
      expect(answers.every((a) => a.at.getTime() > (first as HistoryAction).at.getTime())).toBe(true);
      if (row.kind === 'dm') {
        expect(row.post_id, `${id} post`).toBeNull();
        expect(answers.every((a) => a.author.kind === 'assistant')).toBe(true);
      } else {
        // A comment is on one of history's own published posts, published before it, on the same account
        const post = posts.find((p) => p.id === row.post_id);
        expect(post, `${id} post ${String(row.post_id)}`).toBeDefined();
        expect(post?.account).toBe(row.account_id);
        expect(post?.at as number, `${id} comes after its post`).toBeLessThan((first as HistoryAction).at.getTime());
        const draft = list.find((a): a is Extract<HistoryAction, { kind: 'draft' }> => a.kind === 'draft');
        expect(draft, `${id} draft`).toBeDefined();
        expect(answers).toHaveLength(1);
        expect(answers[0]).toMatchObject({ author: { kind: 'staff', id: draft?.approve_by }, text: draft?.text });
        expect(list.find((a): a is Extract<HistoryAction, { kind: 'triage' }> => a.kind === 'triage' && a.assistant === 'off')).toMatchObject({ team_key: 'front_office' });
        // In open hours, so staff answer inside their promise
        const h = hoursOn(PROFILE, dayOf(first.at));
        expect(h, `${id} on an open day`).not.toBeNull();
        expect(minuteOfDay(first.at)).toBeGreaterThanOrEqual((h?.open as number) + 15);
        expect(minuteOfDay(answers[0]?.at as Date)).toBeLessThan((h?.close as number) - 5);
      }
    }

    // Exactly one comment has health details: FD-77's own triage says `private` for it and `reply` for every other comment
    const verdicts = comments.map((t) => ({ t, v: triageComment({ db: real }, textOf(t.list), rowOf(t.list).author_name as string) }));
    const priv = verdicts.filter((x) => x.v === 'private').map((x) => x.t);
    expect(verdicts.filter((x) => x.v !== 'private').every((x) => x.v === 'reply'), 'every other comment is an ordinary one').toBe(true);
    expect(priv).toHaveLength(1);
    const list = (priv[0] as { list: HistoryAction[] }).list;
    // As the private path handles it: the assistant off and the front office, priority high, the private note, the private draft, a person's approval
    const triages = list.filter((a): a is Extract<HistoryAction, { kind: 'triage' }> => a.kind === 'triage');
    expect(triages.map((a) => [a.assistant ?? null, a.team_key ?? null, a.priority ?? null, a.actor.kind])).toEqual([
      ['off', 'front_office', null, 'system'],
      [null, null, 'high', 'system'],
    ]);
    expect(list.find((a) => a.kind === 'note')).toMatchObject({ text: PRIVATE_NOTE, actor: { kind: 'system' } });
    const draft = list.find((a): a is Extract<HistoryAction, { kind: 'draft' }> => a.kind === 'draft');
    expect(draft?.text).toBe(privateDraft(phone));
    expect(list.filter((a) => a.kind === 'outbound')).toHaveLength(1);
    // Nothing hides it: no hide action, no row beyond the thread's, and in the database the thread is not hidden and no audit row exists
    expect(all.filter((a) => a.kind === 'row' && a.table !== 'social_threads')).toEqual([]);
    expect(real.prepare('SELECT COUNT(*) FROM social_threads WHERE hidden != 0').pluck().get()).toBe(0);
    expect(real.prepare('SELECT COUNT(*) FROM audit_log').pluck().get()).toBe(0);

    // The real writer left the private thread as the handler would: resolved, high, assistant off, the team, the note, the draft sent by its approver
    const row = rowOf(list);
    const c = real
      .prepare("SELECT c.id, c.status, c.priority, c.assistant, c.team_id, t.key AS team FROM conversations c JOIN social_threads s ON s.conversation_id = c.id LEFT JOIN teams t ON t.id = c.team_id WHERE s.external_ref = ?")
      .get(row.external_ref) as { id: number; status: string; priority: string; assistant: string; team: string };
    expect(c).toMatchObject({ status: 'resolved', priority: 'high', assistant: 'off', team: 'front_office' });
    const kept = real.prepare("SELECT kind, author_kind, body, draft_state FROM conversation_messages WHERE conversation_id = ? AND kind IN ('note', 'draft') ORDER BY id").all(c.id);
    expect(kept).toEqual([
      { kind: 'note', author_kind: 'system', body: PRIVATE_NOTE, draft_state: null },
      { kind: 'draft', author_kind: 'assistant', body: privateDraft(phone), draft_state: 'sent' },
    ]);
    // Every thread ends resolved in the database, and no staff answer breached its promise
    expect(real.prepare("SELECT COUNT(*) FROM conversations WHERE status != 'resolved'").pluck().get()).toBe(0);
    expect(breaches, 'breaches the hourly sweeps found').toBe(0);

    // With no account routed, nothing is written: no account at all, or only accounts that are not connected with routing on
    for (const accounts of [[], ACCOUNTS.filter((a) => !ROUTED.includes(a.id))]) {
      const c2 = make(accounts);
      expect(windowDays(c2).flatMap((d) => planDay(c2, d, socialPart))).toEqual([]);
    }
  });
});
