import { closures } from '../../content/auto/closureNotice.js';
import { isoWeekOf } from '../../content/auto/weeklyTip.js';
import { weekOf } from '../../content/calendar.js';
import { quoteBlock } from '../../content/check.js';
import { ORAL_HEALTH_TIPS } from '../../content/tips.js';
import type { ContentChannel, ContentStatus, ContentType } from '../../contracts.js';
import { SOCIAL_NETWORKS, type SocialNetwork } from '../../integrations/contracts/social.js';
import { createRandom, deriveSeed, type Random } from '../../lib/random.js';
import { readablePhone } from '../../lib/phone.js';
import { addDays, weekdayOf, type LocalDate } from '../../lib/time.js';
import { instantAt, minuteIn, staffFor, MINUTE_MS } from './plan.js';
import type { HistoryAccount, HistoryAction, HistoryContext, HistoryPart } from './types.js';

// The content part (FD-102): what the Content library holds after a few months of use. Everything here is a flagged `content_items` row,
// with its `social_posts` and `content_automation_runs` rows; no approval item is opened for an item in review (ruling 5: FD-75's own
// `toReview` allows an item in review with none, "approvable on Content"), so a run leaves no exception and no operations item open.
//
// - Published: 2 to 3 posts a week on weekdays (a week is Monday to Sunday, so a partial week at the window's edge holds fewer), one
//   `published` `social_posts` row per routed account (connected, routing on; one a network), with an invented `post_id` and `url` in a form
//   the social mock never issues (`hist_`). With no routed account there is nothing to publish to, so nothing is published or scheduled.
// - The automations with a source (`HistoryGrowth.automations`) make the posts their rule names, and take a slot of their week: the
//   Monday tip, a closure notice 7 days before the closure, a quote from a 5-star review, the best lead-form ad. Each is claimed in
//   `content_automation_runs` under FD-76's own reference, with its item. An automation with no source has no run.
// - Items in every status, made in the window's last days: drafting, in review, approved, one needing consent (a mirror patient featured,
//   consent `needed`, no request made), and 7 scheduled posts, one for each of the 7 days after the anchor.
// Texts are FD-76's own fixed tips and a few of this file's: none holds a price, a promise, advice to one person or a name (the test runs
// FD-75's content check over every item).

type Row = Extract<HistoryAction, { kind: 'row' }>;
type Kind = 'tip' | 'closure' | 'review' | 'ad' | 'manual';

export interface PostTarget {
  account_id: string;
  network: SocialNetwork;
  post_id: string;
  url: string;
  at: number;
}

export interface PlannedItem {
  /** the episode this item's rows share */
  key: string;
  day: LocalDate;
  created: number;
  values: Record<string, unknown>;
  posts: PostTarget[];
  run: { automation: string; source_ref: string } | null;
}

export interface ContentPlan {
  byDay: Map<LocalDate, PlannedItem[]>;
  /** the published ones, oldest first: the social part comments on these */
  published: PlannedItem[];
  /** the routed accounts the posts went to, in account id order */
  accounts: HistoryAccount[];
}

const HASHTAGS = '#oralhealth #healthysmile #dentaltips';
const TIP_VISUAL = 'A bright, friendly graphic with the tip in large type and a smiling toothbrush, with no real person in it';
const CLOSURE_VISUAL = "A simple graphic of the practice's door with a closed sign and the dates, with no real person in it";
const REVIEW_VISUAL = "A warm, welcoming photo of the practice's front desk or waiting room, with no real person in it";
const REVIEW_CAPTION = 'Words like these are why we do what we do. Thank you for sharing.';
const QUOTES = [
  'Everyone at the front desk was kind and the visit felt easy from start to finish.',
  'The hygienist explained each step and I never felt rushed in the chair.',
  'Booking was simple and the whole team made my family feel welcome.',
  'A calm, clean office and a team that listens. We are glad we found them.',
  'My kids actually look forward to their visits now, and so do I.',
  'Easy to reach, easy to schedule, and the staff were friendly the whole time.',
] as const;

/** Posts of the practice's own, in its voice: general, with no price, no promise and no name. */
const PRACTICE_POSTS: readonly { title: string; body: string; visual: string }[] = [
  { title: 'Meet the front desk team', body: 'The friendly faces who keep your mornings running smoothly are here Monday to Friday. Stop by and say hello.', visual: 'The front desk team waving, with no patient in the picture' },
  { title: 'Our kids corner', body: 'Books, a fish tank and a little room to wiggle: our kids corner is ready for young visitors and their families.', visual: 'The kids corner with its books and fish tank' },
  { title: 'A tour of the office', body: 'From the lobby to the hygiene rooms, here is a quick look at where your visit happens.', visual: 'A walk through the office, with no patient in the picture' },
  { title: 'Fall is for family check-ups', body: 'Schedules fill up as the school year begins. A family visit takes the guesswork out of the season.', visual: 'A family-friendly graphic of autumn leaves and a smile' },
  { title: 'Thank you, neighbors', body: 'Thank you for trusting us with your smiles. We are proud to be part of this community.', visual: 'A warm thank-you graphic with the practice logo' },
  { title: 'A day in the hygiene room', body: 'Cleanings are about more than a bright smile: your hygienist checks teeth and gums and answers your questions along the way.', visual: 'The hygiene room, ready for a visit, with no patient in the picture' },
];

const OTHER_TYPES = {
  blog_article: {
    title: 'What to expect at a first visit',
    body: 'A first visit is mostly a conversation. We ask about your health and your smile, take any pictures the dentist needs, and look at your teeth and gums together. Then we talk through what we saw and what, if anything, comes next. Bring a list of questions, and your insurance card if you have one.',
    visual: null,
    channels: ['website'] as ContentChannel[],
  },
  video_script: {
    title: 'A short tour of the office',
    body: 'Scene one: the front door and the waiting room, with the team saying hello. Scene two: the hygiene room, with the chair and the lights. Scene three: the team waving goodbye. Keep it under a minute and leave patients out of the picture.',
    visual: 'A handheld walk through the office with no patient in the shot',
    channels: ['youtube', 'tiktok'] as ContentChannel[],
  },
  email_newsletter: {
    title: 'News from the practice',
    body: 'Hello from the team. This season we are sharing a few simple habits for healthy smiles, a look at our kids corner and a reminder of our hours. Reply to this email if there is something you would like us to write about.',
    visual: null,
    channels: ['email'] as ContentChannel[],
  },
};

const VERSION: Readonly<Record<ContentStatus, number>> = { drafting: 1, needs_consent: 2, in_review: 2, approved: 3, scheduled: 4, published: 4 };
const isWeekday = (d: LocalDate): boolean => weekdayOf(d) !== 'sat' && weekdayOf(d) !== 'sun';
const alnum = (seed: number, ...key: string[]): string => deriveSeed(seed, 'hist', ...key).toString(36).padStart(7, '0');
const NETWORK_HOST: Partial<Record<SocialNetwork, string>> = { google_business: 'business.demo' };

/** The accounts a post goes to: connected with routing on, the first of each network by id, in id order. */
function routedAccounts(ctx: HistoryContext): HistoryAccount[] {
  const seen = new Set<string>();
  const out: HistoryAccount[] = [];
  for (const a of [...(ctx.growth?.social_accounts ?? [])].sort((x, y) => x.id.localeCompare(y.id))) {
    if (!a.connected || !a.route_inbox || !(SOCIAL_NETWORKS as readonly string[]).includes(a.network) || seen.has(a.network)) continue;
    seen.add(a.network);
    out.push(a);
  }
  return out;
}

const channelsOf = (accounts: readonly HistoryAccount[]): SocialNetwork[] => SOCIAL_NETWORKS.filter((n) => accounts.some((a) => a.network === n));

const dayLabel = (date: LocalDate): string => new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));

interface Slot {
  day: LocalDate;
  kind: Kind;
  /** a tip's week label, a closure's first date, a review's invented number, an ad's campaign id */
  ref?: string;
}

const plans = new WeakMap<HistoryContext, ContentPlan>();

/**
 * The window's content, worked out once per context. Pure: every choice comes from `deriveSeed` over the seed and the context's own
 * facts, so planning day 40 alone gives what planning days 1 to 40 would.
 */
export function contentPlan(ctx: HistoryContext): ContentPlan {
  const hit = plans.get(ctx);
  if (hit) return hit;
  const g = ctx.growth;
  const accounts = routedAccounts(ctx);
  const plan: ContentPlan = { byDay: new Map(), published: [], accounts };
  plans.set(ctx, plan);
  // With no routed account the library is left as it is: the default rig (no sync has run) keeps its history as FD-78 wrote it, and a
  // library with nothing to publish to has no use for a month of posts
  if (g === undefined || accounts.length === 0) return plan;

  const channels = channelsOf(accounts);
  const days: LocalDate[] = [];
  for (let d = ctx.from; d <= ctx.to; d = addDays(d, 1)) days.push(d);
  const inWindow = (d: LocalDate): boolean => d >= ctx.from && d <= ctx.to;
  const have = new Map(g.automations.map((a) => [a.key, a.sources]));
  const items: PlannedItem[] = [];
  const used = new Map<LocalDate, number>();
  const nextKey = (day: LocalDate): string => {
    const n = used.get(day) ?? 0;
    used.set(day, n + 1);
    return `content:${day}:${n}`;
  };
  const staffOf = (rng: Random): number | null => staffFor(ctx, 'front_office', rng)?.staff ?? null;
  const add = (it: PlannedItem): void => {
    items.push(it);
  };

  // ── the published stream, week by week
  {
    const weeks = [...new Set(days.filter(isWeekday).map((d) => weekOf(d)))];
    const lead = (g.ads?.campaigns ?? []).filter((c) => c.type === 'lead_form').map((c) => c.id);
    // Which weeks make a quote from a 5-star review and which a top ad: the weeks the seed ranks first
    const rank = (what: string): LocalDate[] => [...weeks].sort((a, b) => deriveSeed(ctx.seed, what, a) - deriveSeed(ctx.seed, what, b));
    const reviewWeeks = new Map(rank('review-week').slice(0, Math.min(have.get('review_to_post') ?? 0, 6)).map((w, i) => [w, i + 1]));
    const adWeeks = new Map(rank('ad-week').slice(0, have.has('top_ads') ? lead.length : 0).map((w, i) => [w, lead[i] as string]));
    // A closure notice is made 7 days before its first date (the next weekday when that is a weekend)
    const closing = have.has('closure_notice')
      ? closures(ctx.profile).map((c) => {
          let made = addDays(c.first, -7);
          while (!isWeekday(made)) made = addDays(made, 1);
          return { made, first: c.first, last: c.last };
        })
      : [];

    for (const monday of weeks) {
      const open = Array.from({ length: 5 }, (_, i) => addDays(monday, i)).filter(inWindow);
      const rng = createRandom(deriveSeed(ctx.seed, 'content', 'week', monday));
      const taken = new Set<LocalDate>();
      const free = (): LocalDate | null => {
        const rest = open.filter((d) => !taken.has(d));
        if (rest.length === 0) return null;
        const day = rng.pick(rest);
        taken.add(day);
        return day;
      };
      const fixed: Slot[] = [];
      if (have.has('weekly_tip') && open.includes(monday)) {
        const { year, week } = isoWeekOf(monday);
        fixed.push({ day: monday, kind: 'tip', ref: `${year}-W${String(week).padStart(2, '0')}` });
      }
      for (const c of closing) if (weekOf(c.made) === monday && inWindow(c.made)) fixed.push({ day: c.made, kind: 'closure', ref: c.first });
      const r = reviewWeeks.get(monday);
      if (r !== undefined) fixed.push({ day: open[rng.int(0, open.length - 1)] as LocalDate, kind: 'review', ref: String(r) });
      const ad = adWeeks.get(monday);
      if (ad !== undefined) fixed.push({ day: open[rng.int(0, open.length - 1)] as LocalDate, kind: 'ad', ref: ad });

      const target = Math.max(2 + rng.int(0, 1), Math.min(3, fixed.length));
      const slots: Slot[] = [];
      // An automation's post keeps its own day (a closure notice is made 7 days ahead); the team's own posts take the days left
      for (const s of fixed.slice(0, 3)) {
        taken.add(s.day);
        slots.push(s);
      }
      while (slots.length < target) {
        const day = free();
        if (day === null) break;
        slots.push({ day, kind: 'manual' });
      }
      slots.sort((a, b) => a.day.localeCompare(b.day));

      for (const slot of slots) {
        const key = nextKey(slot.day);
        const r2 = createRandom(deriveSeed(ctx.seed, 'content', key));
        const week = isoWeekOf(monday).week;
        let text: { title: string; body: string; visual: string | null };
        let source = 'manual';
        let ref: string | null = null;
        let ai = 0;
        let run: PlannedItem['run'] = null;
        let minute = minuteIn(r2, 9 * 60, 14 * 60);
        let by: number | null = staffOf(r2);
        switch (slot.kind) {
          case 'tip': {
            const tip = ORAL_HEALTH_TIPS[week % 52] as (typeof ORAL_HEALTH_TIPS)[number];
            text = { title: tip.title, body: `${tip.body}\n\n${HASHTAGS}`, visual: TIP_VISUAL };
            source = 'tip';
            ref = slot.ref as string;
            run = { automation: 'weekly_tip', source_ref: `week:${ref}` };
            minute = 8 * 60 + minuteIn(r2, 0, 4);
            by = null;
            break;
          }
          case 'closure': {
            const c = closing.find((x) => x.first === slot.ref) as (typeof closing)[number];
            const range = c.last === c.first ? dayLabel(c.first) : `${dayLabel(c.first)} through ${dayLabel(c.last)}`;
            text = {
              title: `Closed ${range}`,
              body: `${ctx.profile.name} will be closed ${range}. We will be back on the next day we are open. For a dental emergency, call ${readablePhone(ctx.profile.phone)} for instructions.`,
              visual: CLOSURE_VISUAL,
            };
            source = 'closure';
            ref = c.first;
            run = { automation: 'closure_notice', source_ref: `closure:${ref}` };
            minute = 8 * 60 + minuteIn(r2, 0, 20);
            by = null;
            break;
          }
          case 'review': {
            // An invented review: the automation's own references are review ids, which the context does not carry
            ref = `hist_${slot.ref}`;
            text = { title: 'Kind words from a patient', body: `${REVIEW_CAPTION}\n\n${quoteBlock(QUOTES[Number(slot.ref) % QUOTES.length] as string, 'Google')}`, visual: REVIEW_VISUAL };
            source = 'review';
            run = { automation: 'review_to_post', source_ref: `review:${ref}` };
            by = null;
            break;
          }
          case 'ad': {
            ref = slot.ref as string;
            text = {
              title: 'A calm, thorough first visit',
              body: 'New to the neighborhood? Meet the team, see the office and take your time with a calm, thorough first visit. We would love to meet you.',
              visual: 'A smiling front desk team welcoming a visitor, with no real person in it',
            };
            source = 'top_ad';
            ai = 1;
            run = { automation: 'top_ads', source_ref: `ad:${ref}` };
            minute = 8 * 60 + minuteIn(r2, 5, 25);
            by = null;
            break;
          }
          default: {
            // A post of the team's own: a tip of another week, or one of the practice's own posts; a third of them written with the assistant
            const own = r2.chance(0.4);
            const post = own ? (PRACTICE_POSTS[deriveSeed(ctx.seed, 'own', key) % PRACTICE_POSTS.length] as (typeof PRACTICE_POSTS)[number]) : null;
            const tip = ORAL_HEALTH_TIPS[(week + 17 + (deriveSeed(ctx.seed, 'tip', key) % 20)) % 52] as (typeof ORAL_HEALTH_TIPS)[number];
            text = post !== null ? post : { title: tip.title, body: `${tip.body}\n\n${HASHTAGS}`, visual: TIP_VISUAL };
            if (r2.chance(0.3)) {
              source = 'generated';
              ai = 1;
            }
          }
        }
        const created = instantAt(slot.day, minute, r2.int(0, 59)).getTime();
        const published = created + minuteIn(r2, 45, 180) * MINUTE_MS + r2.int(0, 59) * 1000;
        const posts: PostTarget[] = accounts.map((acct, i) => {
          const id = `hist_${alnum(ctx.seed, key, acct.id)}${alnum(ctx.seed, key, acct.id, 'b')}`.slice(0, 20);
          const network = acct.network as SocialNetwork;
          return { account_id: acct.id, network, post_id: id, url: `https://${NETWORK_HOST[network] ?? `${network}.demo`}/atlanticdental/${id}`, at: published + (i + 1) * 4000 };
        });
        add({
          key,
          day: slot.day,
          created,
          posts,
          run,
          values: {
            type: 'social_post',
            title: text.title,
            body: text.body,
            visual: text.visual,
            channels: JSON.stringify(channels),
            tags: '[]',
            status: 'published',
            source,
            source_ref: ref,
            ai,
            featured_patient_id: null,
            consent_state: null,
            published_at: new Date(published).toISOString(),
            version: VERSION.published,
            created_by: by,
            updated_by: staffOf(createRandom(deriveSeed(ctx.seed, 'content', key, 'approver'))),
            created_at: new Date(created).toISOString(),
            updated_at: new Date(published).toISOString(),
          },
        });
      }
    }
  }

  // ── the items still on their way, made on the last weekdays of the window
  const recent = days.filter(isWeekday).slice(-4).reverse();
  if (recent.length === 4) {
    const status = (n: number, st: ContentStatus, type: ContentType, extra: Record<string, unknown> = {}): void => {
      const day = recent[n % 4] as LocalDate;
      const key = nextKey(day);
      const r = createRandom(deriveSeed(ctx.seed, 'content', key));
      const created = instantAt(day, minuteIn(r, 9 * 60, 16 * 60), r.int(0, 59)).getTime();
      const tip = ORAL_HEALTH_TIPS[(deriveSeed(ctx.seed, 'status', key) % 52) as number] as (typeof ORAL_HEALTH_TIPS)[number];
      const other = type === 'social_post' ? null : OTHER_TYPES[type as keyof typeof OTHER_TYPES];
      const body = other ?? { title: tip.title, body: `${tip.body}\n\n${HASHTAGS}`, visual: TIP_VISUAL, channels: (channels.length > 0 ? channels : ['instagram', 'facebook']) as ContentChannel[] };
      const staff = staffOf(r);
      add({
        key,
        day,
        created,
        posts: [],
        run: null,
        values: {
          type,
          title: body.title,
          body: body.body,
          visual: body.visual,
          channels: JSON.stringify(body.channels),
          tags: '[]',
          status: st,
          source: 'manual',
          source_ref: null,
          ai: 0,
          featured_patient_id: null,
          consent_state: null,
          version: VERSION[st],
          created_by: staff,
          updated_by: staff,
          created_at: new Date(created).toISOString(),
          updated_at: new Date(created + minuteIn(r, 2, 40) * MINUTE_MS).toISOString(),
          ...extra,
        },
      });
    };
    status(0, 'drafting', 'social_post');
    status(1, 'drafting', 'blog_article');
    status(1, 'in_review', 'social_post');
    status(2, 'in_review', 'video_script');
    status(2, 'approved', 'social_post');
    status(3, 'approved', 'email_newsletter');
    if (ctx.patients.length > 0) {
      const patient = ctx.patients[deriveSeed(ctx.seed, 'consent') % ctx.patients.length] as (typeof ctx.patients)[number];
      // The check that sent it to consent ran minutes after it was made; nothing was requested
      status(3, 'needs_consent', 'social_post', { featured_patient_id: patient.id, consent_state: 'needed', consent_checked_at: undefined });
      const last = items[items.length - 1] as PlannedItem;
      last.values.consent_checked_at = new Date(last.created + 2 * MINUTE_MS).toISOString();
    }

    // Seven scheduled, one for each of the 7 days after the anchor, made on the last three weekdays; the live scheduler publishes them
    {
      const anchor = addDays(ctx.to, 1);
      for (let k = 1; k <= 7; k++) {
        const madeOn = recent[k % 3] as LocalDate;
        const key = nextKey(madeOn);
        const r = createRandom(deriveSeed(ctx.seed, 'content', key));
        const created = instantAt(madeOn, minuteIn(r, 9 * 60, 16 * 60), r.int(0, 59)).getTime();
        const tip = ORAL_HEALTH_TIPS[(deriveSeed(ctx.seed, 'scheduled', String(k)) % 52) as number] as (typeof ORAL_HEALTH_TIPS)[number];
        const staff = staffOf(r);
        const at = instantAt(addDays(anchor, k), 9 * 60 + minuteIn(r, 0, 120));
        add({
          key,
          day: madeOn,
          created,
          posts: [],
          run: null,
          values: {
            type: 'social_post',
            title: tip.title,
            body: `${tip.body}\n\n${HASHTAGS}`,
            visual: TIP_VISUAL,
            channels: JSON.stringify(channels),
            tags: '[]',
            status: 'scheduled',
            source: 'manual',
            source_ref: null,
            ai: 0,
            featured_patient_id: null,
            consent_state: null,
            scheduled_for: at.toISOString(),
            version: VERSION.scheduled,
            created_by: staff,
            updated_by: staff,
            created_at: new Date(created).toISOString(),
            updated_at: new Date(created + 20 * MINUTE_MS).toISOString(),
          },
        });
      }
    }
  }

  for (const it of items.sort((a, b) => a.created - b.created || a.key.localeCompare(b.key))) {
    plan.byDay.set(it.day, [...(plan.byDay.get(it.day) ?? []), it]);
    if (it.values.status === 'published') plan.published.push(it);
  }
  return plan;
}

function plan(ctx: HistoryContext, day: LocalDate): HistoryAction[] {
  const out: HistoryAction[] = [];
  for (const it of contentPlan(ctx).byDay.get(day) ?? []) {
    const row = (table: Row['table'], at: number, values: Record<string, unknown>): void => {
      out.push({ at: new Date(at), episode: it.key, kind: 'row', table, values });
    };
    row('content_items', it.created, it.values);
    for (const p of it.posts) row('social_posts', p.at, { account_id: p.account_id, state: 'published', post_id: p.post_id, url: p.url, attempts: 1, error_code: null });
    if (it.run !== null) row('content_automation_runs', it.created, { ...it.run });
  }
  return out.sort((a, b) => a.at.getTime() - b.at.getTime());
}

export const contentPart: HistoryPart = { key: 'content', plan };
