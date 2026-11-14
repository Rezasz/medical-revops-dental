import { readablePhone } from '../../lib/phone.js';
import { createRandom, deriveSeed, type Random } from '../../lib/random.js';
import { addDays, weekdayOf, type LocalDate } from '../../lib/time.js';
import { PRIVATE_NOTE, privateDraft } from '../../social/comments.js';
import { contentPlan } from './content.js';
import { personOf } from './growth.js';
import { ASSISTANT, Acts, MINUTE_MS, SYSTEM, exchange, hoursOn, instantAt, minuteIn, sortByTime, staffFor } from './plan.js';
import { inboundText, replyText, type Lang } from './texts.js';
import type { HistoryAccount, HistoryAction, HistoryContext, HistoryPart } from './types.js';

// The social part (FD-102): the DMs and comments the routed accounts brought into the shared inbox, all answered and resolved. They are
// threads FD-77's inbox sync would have made: an `inbound` on the `social` channel at `dm:<account>:<user>` or `cm:<account>:<comment>`,
// with the `social_threads` row it writes beside it (a `hist_` reference no network issues, an invented author, and for a comment the
// published post it is on: one of the content part's own). An account that is not connected with routing on brings none.
//
// - A DM at or after routing runs the default chain, so the assistant may answer: a turn, the answer, then the thread resolved.
// - A comment runs the public comment handler alone, which never lets the assistant speak in public: it turns the assistant off, gives
//   the thread to the front office and leaves a draft, and a staff member approves it (a staff `outbound` after the `draft`) in open hours.
// - One comment mentions health details, and takes the handler's private path as `triageComment` sends it: priority high, the private
//   note, the assistant's private draft, a staff approval, resolved. It is never hidden: hiding calls the network and writes an audit row.
// Fictional only: names come from growth.ts's invented lists, and every text is fixed per language here.

const COMMENTS: Record<Lang, readonly { say: string; reply: string }[]> = {
  en: [
    { say: 'Love this! Such a friendly team.', reply: 'Thank you so much! We are glad you think so.' },
    { say: 'Do you take new patients?', reply: 'Yes, we are welcoming new patients. Send us a direct message and we will help you get started.' },
    { say: 'Thanks for the tip, I am going to try it.', reply: 'We are glad it helps. Thank you for following along!' },
    { say: 'Are you open on Saturdays?', reply: 'Our hours are on our website, and our team is happy to help by direct message.' },
  ],
  es: [
    { say: '¡Me encanta! Qué equipo tan amable.', reply: '¡Muchas gracias! Nos alegra que lo piense.' },
    { say: '¿Aceptan pacientes nuevos?', reply: 'Sí, damos la bienvenida a pacientes nuevos. Envíenos un mensaje directo y le ayudamos a empezar.' },
    { say: 'Gracias por el consejo, lo voy a probar.', reply: 'Nos alegra que le sirva. ¡Gracias por seguirnos!' },
    { say: '¿Abren los sábados?', reply: 'Nuestro horario está en el sitio web, y con gusto le ayudamos por mensaje directo.' },
  ],
};
/** The one comment with health details (English: the triage reads it in the languages the assistant is set to). */
const PRIVATE_COMMENTS = [
  'I had a root canal last week and the tooth still hurts. I was also billed twice for it.',
  'My crown fell off after the procedure and I am still in pain. Why was my insurance charged so much?',
] as const;

/** The chance, for each routed account, that a day brings a DM thread or a comment thread. */
const DM_CHANCE = 0.1;
const COMMENT_CHANCE = 0.14;
const DAY_MINUTES = 24 * 60;
const FRONT_OFFICE = 'front_office';

const alnum = (seed: number, ...key: string[]): string => deriveSeed(seed, 'hist', ...key).toString(36).padStart(7, '0');
const routedAccounts = (ctx: HistoryContext): HistoryAccount[] => (ctx.growth?.social_accounts ?? []).filter((a) => a.connected && a.route_inbox).sort((a, b) => a.id.localeCompare(b.id));
const authorOf = (ctx: HistoryContext, ref: string): string => {
  const p = personOf(ctx, `social:${ref}`);
  return `${p.first} ${p.last.slice(0, 1)}.`;
};

/** The published posts of the account in the 14 days that end a day before this one: what a comment may be on. They are the content part's own. */
function postsFor(ctx: HistoryContext, account: string, day: LocalDate): { id: string; at: number }[] {
  const from = instantAt(addDays(day, -14), 0).getTime();
  const to = instantAt(day, 0).getTime() - DAY_MINUTES * MINUTE_MS + 1;
  return contentPlan(ctx).published.flatMap((it) => it.posts.filter((p) => p.account_id === account && p.at >= from && p.at <= to).map((p) => ({ id: p.post_id, at: p.at })));
}

interface Private {
  day: LocalDate;
  account: string;
}
const privates = new WeakMap<HistoryContext, Private | null>();

/** The day and account of the window's one private comment: the first open day from about 60 % in, with a post to comment on. */
function privateOf(ctx: HistoryContext): Private | null {
  if (privates.has(ctx)) return privates.get(ctx) ?? null;
  const days: LocalDate[] = [];
  for (let d = ctx.from; d <= ctx.to; d = addDays(d, 1)) days.push(d);
  const start = Math.floor(days.length * 0.6);
  const accounts = routedAccounts(ctx);
  let found: Private | null = null;
  for (const day of [...days.slice(start), ...days.slice(0, start).reverse()]) {
    if (hoursOn(ctx.profile, day) === null || weekdayOf(day) === 'sat' || weekdayOf(day) === 'sun') continue;
    const account = accounts.find((a) => postsFor(ctx, a.id, day).length > 0);
    if (account !== undefined) {
      found = { day, account: account.id };
      break;
    }
  }
  privates.set(ctx, found);
  return found;
}

const threadRow = (a: Acts, at: number, v: { account: string; kind: 'dm' | 'comment'; ref: string; post: string | null; author: string }): void =>
  a.add(at, { kind: 'row', table: 'social_threads', values: { account_id: v.account, kind: v.kind, external_ref: v.ref, post_id: v.post, author_name: v.author, hidden: 0 } });

/** A DM: the author writes, the assistant answers a few seconds later, and the thread is resolved a minute or more after. */
function dm(ctx: HistoryContext, day: LocalDate, n: number, account: string, rng: Random): HistoryAction[] {
  const a = new Acts(`soc:dm:${day}:${account}:${n}`);
  const ref = `hist_u${alnum(ctx.seed, 'dm', account, day, String(n))}`;
  const lang: Lang = personOf(ctx, `social:${ref}`).lang;
  const scenario = ctx.scenarios.find((s) => (s.key === 'hours_faq' || s.key === 'new_patient_intake') && s.policy === 'auto')?.key ?? null;
  const at = instantAt(day, minuteIn(rng, 8 * 60, 21 * 60), rng.int(0, 59)).getTime();
  const th = { channel: 'social' as const, address: `dm:${account}:${ref}`, patient_id: null };
  const answered = exchange(a, at, th, { patient: inboundText(rng, scenario, lang), assistant: replyText(rng, 'answer', lang), scenario, outcome: 'replied' }, rng);
  threadRow(a, at, { account, kind: 'dm', ref, post: null, author: authorOf(ctx, ref) });
  a.add(answered + minuteIn(rng, 1, 5) * MINUTE_MS, { kind: 'resolve', actor: ASSISTANT });
  return a.list;
}

/**
 * A comment on one of the practice's own published posts. It arrives in open hours (a staff member's answer then falls inside the
 * promise), the handler's triage runs, the draft waits, and a staff member approves it 3 to 12 minutes later and resolves the thread.
 * The private comment takes the private path: the note, and the private draft in place of the reply.
 */
function comment(ctx: HistoryContext, day: LocalDate, key: string, account: string, post: { id: string; at: number }, rng: Random, privateOne: boolean): HistoryAction[] {
  const hours = hoursOn(ctx.profile, day);
  const staff = staffFor(ctx, FRONT_OFFICE, rng);
  if (hours === null || staff === null) return [];
  const a = new Acts(`soc:cm:${key}`);
  const ref = `hist_c${alnum(ctx.seed, 'cm', account, key)}`;
  const lang: Lang = privateOne ? 'en' : personOf(ctx, `social:${ref}`).lang;
  const said = privateOne ? (PRIVATE_COMMENTS[deriveSeed(ctx.seed, 'private') % PRIVATE_COMMENTS.length] as string) : (COMMENTS[lang][rng.int(0, COMMENTS[lang].length - 1)] as { say: string; reply: string });
  const text = typeof said === 'string' ? said : said.say;
  const at = instantAt(day, minuteIn(rng, hours.open + 15, hours.close - 60), rng.int(0, 59)).getTime();
  const th = { channel: 'social' as const, address: `cm:${account}:${ref}`, patient_id: null };
  const who = { kind: 'staff' as const, id: staff.staff };
  a.add(at, { kind: 'inbound', ...th, text });
  threadRow(a, at, { account, kind: 'comment', ref, post: post.id, author: authorOf(ctx, ref) });
  // The handler: the assistant off and the front office on a new thread, then by triage a reply draft, or the private path
  a.add(at, { kind: 'triage', assistant: 'off', team_key: FRONT_OFFICE, actor: SYSTEM });
  let draft: string;
  if (privateOne) {
    a.add(at + 1000, { kind: 'triage', priority: 'high', actor: SYSTEM });
    a.add(at + 1000, { kind: 'note', text: PRIVATE_NOTE, actor: SYSTEM });
    draft = privateDraft(readablePhone(ctx.profile.phone));
  } else {
    draft = typeof said === 'string' ? '' : said.reply;
  }
  a.add(at + 2000, { kind: 'draft', text: draft, approve_by: staff.staff });
  const approved = at + minuteIn(rng, 3, 12) * MINUTE_MS + rng.int(0, 59) * 1000;
  a.add(approved, { kind: 'outbound', author: who, text: draft });
  a.add(approved + minuteIn(rng, 1, 3) * MINUTE_MS, { kind: 'resolve', actor: who });
  return a.list;
}

function plan(ctx: HistoryContext, day: LocalDate): HistoryAction[] {
  const accounts = routedAccounts(ctx);
  if (accounts.length === 0) return [];
  const out: HistoryAction[] = [];
  const priv = privateOf(ctx);
  accounts.forEach((acct, i) => {
    // Each account draws from its own generator, so the day's other accounts do not move its threads
    const r = createRandom(deriveSeed(ctx.seed, 'social', day, acct.id));
    if (r.chance(DM_CHANCE)) out.push(...dm(ctx, day, 0, acct.id, r));
    if (r.chance(COMMENT_CHANCE)) {
      const posts = postsFor(ctx, acct.id, day);
      if (posts.length > 0) out.push(...comment(ctx, day, `${day}:${i}`, acct.id, r.pick(posts), r, false));
    }
    if (priv !== null && priv.day === day && priv.account === acct.id) {
      // Its own generator: the day's other threads do not move it
      const own = createRandom(deriveSeed(ctx.seed, 'social-private', day));
      const posts = postsFor(ctx, acct.id, day);
      if (posts.length > 0) out.push(...comment(ctx, day, 'private', acct.id, own.pick(posts), own, true));
    }
  });
  return sortByTime(out);
}

export const socialPart: HistoryPart = { key: 'social', plan };
