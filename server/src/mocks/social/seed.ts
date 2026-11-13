import { createHash } from 'node:crypto';
import type { SocialNetwork } from '../../integrations/contracts/social.js';

// The seeded social accounts (FD-77, spec §6.14): the practice on nine networks with invented `.demo` handles, four of
// them connected with invented follower counts; ten recent posts; a dozen comments (a question, a compliment, one that
// mentions treatment, a reply under the question and the practice's own reply under the compliment, four older than a
// week); and three DMs, the oldest 30 hours old so its 24-hour window is closed. Times are hours before the mock's
// clock, so a reset at the same instant writes the same rows. Fictional throughout.

export interface MockAccount {
  id: string;
  network: SocialNetwork;
  handle: string;
  name: string;
  connected: boolean;
  followers: number;
}

export interface MockPost {
  id: string;
  account_id: string;
  text: string;
  visual: string | null;
  url: string;
  published_at: string;
  /** a post the app scheduled on the network's own clock (schedule_post); null once published */
  scheduled_at: string | null;
}

export interface MockComment {
  id: string;
  account_id: string;
  post_id: string;
  /** the top-level comment it is under; null for a top-level comment */
  parent_id: string | null;
  /** the account's own id for the practice's reply */
  author_id: string;
  author_name: string;
  text: string;
  at: string;
  hidden: boolean;
}

export interface MockMessage {
  id: string;
  account_id: string;
  user_id: string;
  user_name: string;
  text: string;
  at: string;
}

/** The practice's direct message to a user. */
export interface MockDmReply {
  id: string;
  account_id: string;
  user_id: string;
  text: string;
  at: string;
}

const HOUR = 3_600_000;

const ACCOUNTS: readonly (Omit<MockAccount, 'id' | 'name'> & { host: string })[] = [
  { network: 'instagram', handle: '@atlanticdental.demo', connected: true, followers: 12_400, host: 'instagram.demo' },
  { network: 'facebook', handle: 'atlanticdental.demo', connected: true, followers: 8_650, host: 'facebook.demo' },
  { network: 'google_business', handle: 'atlanticdental.demo', connected: true, followers: 1_320, host: 'business.demo' },
  { network: 'youtube', handle: '@atlanticdental.demo', connected: true, followers: 2_310, host: 'youtube.demo' },
  { network: 'tiktok', handle: '@atlanticdental.demo', connected: false, followers: 0, host: 'tiktok.demo' },
  { network: 'linkedin', handle: 'atlanticdental.demo', connected: false, followers: 0, host: 'linkedin.demo' },
  { network: 'x', handle: '@atlanticdental.demo', connected: false, followers: 0, host: 'x.demo' },
  { network: 'pinterest', handle: 'atlanticdental.demo', connected: false, followers: 0, host: 'pinterest.demo' },
  { network: 'nextdoor', handle: 'atlanticdental.demo', connected: false, followers: 0, host: 'nextdoor.demo' },
];

export const accountIdOf = (network: SocialNetwork): string => `acct_${network}`;

/** Where a post of the account is: an invented host on the network's own `.demo` domain. */
export function postUrl(network: SocialNetwork, postId: string): string {
  const host = ACCOUNTS.find((a) => a.network === network)?.host ?? 'social.demo';
  return `https://${host}/atlanticdental/${postId}`;
}

/** A user's id on an account, from their display name: the same name keeps writing as the same user. */
export function userIdOf(accountId: string, name: string): string {
  return `u_${createHash('sha256').update(`${accountId}\n${name.trim()}`).digest('base64url').slice(0, 16)}`;
}

const POSTS: readonly { network: SocialNetwork; hours: number; text: string; visual: string | null }[] = [
  { network: 'instagram', hours: 330, text: 'Meet the front desk team who keep your mornings running smoothly.', visual: 'The front desk team waving' },
  { network: 'facebook', hours: 300, text: 'Floss before you brush: it lets the fluoride reach between your teeth.', visual: null },
  { network: 'youtube', hours: 260, text: 'A two-minute tour of our office, from the lobby to the hygiene rooms.', visual: 'A walk through the office' },
  { network: 'instagram', hours: 210, text: 'Our new kids corner is open, with books and a fish tank.', visual: 'The kids corner' },
  { network: 'google_business', hours: 180, text: 'We are open Saturday mornings this month.', visual: null },
  { network: 'facebook', hours: 120, text: 'Swap your toothbrush every three months, or after a cold.', visual: 'A row of new toothbrushes' },
  { network: 'instagram', hours: 72, text: 'Sparkling water is fine for teeth; sweetened drinks are the ones to watch.', visual: null },
  { network: 'facebook', hours: 48, text: 'Thank you, Phoenix, for a wonderful community day.', visual: 'A booth at a street fair' },
  { network: 'instagram', hours: 26, text: 'Five small habits for a brighter smile.', visual: 'A smiling toothbrush cartoon' },
  { network: 'youtube', hours: 8, text: 'How to brush with braces, step by step.', visual: 'A short how-to video' },
];

// post: the index into POSTS; reply: the index of the top-level comment it is under; own: the practice wrote it.
const COMMENTS: readonly { post: number; hours: number; author: string; text: string; reply?: number; own?: boolean }[] = [
  { post: 0, hours: 320, author: 'Marisol V.', text: 'Love this crew!' },
  { post: 1, hours: 290, author: 'Dorian F.', text: 'Never knew that, thanks.' },
  { post: 2, hours: 250, author: 'Kaia M.', text: 'The office looks so calm.' },
  { post: 3, hours: 200, author: 'Leander P.', text: 'My kids will love the fish.' },
  { post: 5, hours: 100, author: 'Greer A.', text: 'Good reminder, mine is ancient.' },
  { post: 6, hours: 60, author: 'Hollis N.', text: 'Phew, I live on sparkling water.' },
  { post: 7, hours: 30, author: 'Isolde B.', text: 'Your team is always so kind. We love coming here!' },
  { post: 7, hours: 29, author: '', text: 'Thank you so much! See you soon.', reply: 6, own: true },
  { post: 8, hours: 20, author: 'Jasper C.', text: 'The crown I got last month already feels loose. Is that normal?' },
  { post: 9, hours: 6, author: 'Calla W.', text: 'Do you take new patients on Saturdays?' },
  { post: 9, hours: 5, author: 'Elodie R.', text: 'Following, I would like to know too.', reply: 9 },
  { post: 8, hours: 2, author: 'Bastian O.', text: 'Great tips, thank you!' },
];

const MESSAGES: readonly { network: SocialNetwork; hours: number; author: string; text: string }[] = [
  { network: 'instagram', hours: 30, author: 'Florian D.', text: 'Is parking free at your office?' },
  { network: 'facebook', hours: 10, author: 'Anouk S.', text: 'Can I bring both of my kids to the same appointment?' },
  { network: 'instagram', hours: 3, author: 'Wren T.', text: 'Hi! Do you have any openings next week?' },
];

const at = (nowMs: number, hours: number): string => new Date(nowMs - hours * HOUR).toISOString();
const pad = (n: number): string => String(n + 1).padStart(2, '0');

/** The dataset at `nowMs`, each list oldest first, so the store's change sequence follows time. */
export function socialSeed(nowMs: number, practiceName: string): { accounts: MockAccount[]; posts: MockPost[]; comments: MockComment[]; messages: MockMessage[] } {
  const accounts = ACCOUNTS.map(({ host: _host, ...a }) => ({ ...a, id: accountIdOf(a.network), name: practiceName }));
  const posts = POSTS.map((p, i): MockPost => {
    const id = `post_${pad(i)}`;
    return { id, account_id: accountIdOf(p.network), text: p.text, visual: p.visual, url: postUrl(p.network, id), published_at: at(nowMs, p.hours), scheduled_at: null };
  });
  const comments = COMMENTS.map((c, i): MockComment => {
    const post = posts[c.post] as MockPost;
    const account = post.account_id;
    return {
      id: `cmt_${pad(i)}`,
      account_id: account,
      post_id: post.id,
      parent_id: c.reply === undefined ? null : `cmt_${pad(c.reply)}`,
      author_id: c.own ? account : userIdOf(account, c.author),
      author_name: c.own ? practiceName : c.author,
      text: c.text,
      at: at(nowMs, c.hours),
      hidden: false,
    };
  });
  const messages = MESSAGES.map((m, i): MockMessage => {
    const account = accountIdOf(m.network);
    return { id: `dm_${pad(i)}`, account_id: account, user_id: userIdOf(account, m.author), user_name: m.author, text: m.text, at: at(nowMs, m.hours) };
  });
  return { accounts, posts, comments, messages };
}
