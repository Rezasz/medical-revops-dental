import type { Appointment, Patient } from '../../integrations/contracts/pms.js';
import type { ReviewPlatform } from '../../integrations/contracts/reviews.js';
import { addDays, zonedInstant, type LocalDate } from '../../lib/time.js';
import { createRandom, type Random } from '../random.js';

// The seeded reviews (FD-70, spec §6.14): 799 on the four connected platforms at their own ratings, bodies built from
// topic fragments, authors "First L." from invented lists. Over the last 90 days one review in three is named after a
// Dentrix patient (an adult) whose completed visit was in the 14 days before it, so "Who might this be?" has something to
// find. 95% of reviews older than 3 days carry the practice's reply (the unreplied ones are all over 30 days old); the 3
// reviews of the last 3 days have none, and one of them is 2★. Fictional throughout.

export interface MockReview {
  id: string;
  platform: ReviewPlatform;
  author: string;
  rating: number;
  body: string;
  posted_at: string;
  reply: { body: string; at: string } | null;
}

export interface MockPlatform {
  key: ReviewPlatform;
  connected: boolean;
  public_url: string | null;
  review_url: string | null;
}

/** The connected platforms' seeded counts and ratings: 799 reviews in all. */
export const SEEDED_PLATFORMS: readonly { key: ReviewPlatform; count: number; rating: number }[] = [
  { key: 'google', count: 520, rating: 4.9 },
  { key: 'facebook', count: 140, rating: 4.8 },
  { key: 'yelp', count: 88, rating: 4.4 },
  { key: 'healthgrades', count: 51, rating: 4.7 },
];

const FIRST = ['Avery', 'Bronwyn', 'Caspian', 'Delphine', 'Ezra', 'Fenna', 'Gideon', 'Halsey', 'Imogen', 'Jory', 'Kestrel', 'Lisette', 'Marisol', 'Niko', 'Orla', 'Pascal', 'Quinlan', 'Rosalind', 'Soren', 'Tamsin', 'Ulric', 'Vesna', 'Wren', 'Xiomara', 'Yarrow', 'Zinnia', 'Anouk', 'Bastian', 'Calla', 'Dorian', 'Elodie', 'Florian', 'Greer', 'Hollis', 'Isolde', 'Jasper', 'Kaia', 'Leander', 'Mireya', 'Nell'];
const INITIALS = 'ABCDEFGHJKLMNOPRSTVWZ';

const POSITIVE: readonly string[] = [
  'The front desk team was so friendly and welcoming.',
  'Everyone here is friendly and kind.',
  'Very gentle, and nothing hurt at all.',
  'I get nervous at the dentist, and they made me comfortable the whole time.',
  'No wait at all, they took me right on time.',
  'The office is spotless and really clean.',
  'They explained everything and answered all my questions.',
  'Easy to schedule, and the reminder texts are handy.',
  'My kids love coming here, and the whole family goes now.',
  'Modern office with new equipment.',
  'They squeezed me in the same day for an emergency.',
  'Great experience from start to finish.',
  'Highly recommend this office.',
];
const NEGATIVE: readonly string[] = [
  'I waited over an hour past my time.',
  'The wait was far too long.',
  'There was a surprise charge on my bill and nobody could explain it.',
  'Insurance billing was confusing.',
  'Nobody called me back when I asked.',
  'The front desk felt rushed.',
];
const SPANISH: readonly string[] = [
  'Todos muy amables y el consultorio muy limpio.',
  'Me explicaron todo con paciencia. Muy recomendados.',
  'Atienden a toda la familia, mis hijos están felices.',
];
const REPLIES_HIGH: readonly string[] = [
  "Thank you for taking the time to share this. We're so glad to hear it, and we'll pass your kind words along to the team.",
  'Thank you for the kind words! It means a lot to our whole team.',
  'We appreciate you sharing this. Thank you!',
];
const REPLIES_LOW: readonly string[] = [
  "Thank you for the feedback. We'd welcome the chance to hear more. Please give our office a call.",
  'Thank you for letting us know. We take every concern seriously and would like to talk with you directly. Please call our office.',
];

const isAdult = (dob: string, on: LocalDate): boolean => {
  const [y, m, d] = dob.split('-').map(Number) as [number, number, number];
  const [oy, om, od] = on.split('-').map(Number) as [number, number, number];
  return oy - y > 18 || (oy - y === 18 && (om > m || (om === m && od >= d)));
};

function bodyFor(rand: Random, rating: number): string {
  if (rating >= 4 && rand.chance(0.06)) return rand.pick(SPANISH);
  const pool = rating >= 4 ? POSITIVE : rating === 3 ? [...POSITIVE.slice(0, 4), ...NEGATIVE] : NEGATIVE;
  const picked = rand.shuffle(pool).slice(0, rand.int(1, 2));
  return picked.join(' ');
}

function at(rand: Random, date: LocalDate, zone: string): string {
  const hh = String(rand.int(8, 20)).padStart(2, '0');
  const mm = String(rand.int(0, 59)).padStart(2, '0');
  return zonedInstant(date, `${hh}:${mm}`, zone).toISOString();
}

/** The dataset for a seed and a practice date; `patients` and `appointments` are the Dentrix mock's, read from its store. */
export function generateReviews(opts: { seed: number; today: LocalDate; zone: string; patients: readonly Patient[]; appointments: readonly Appointment[] }): {
  platforms: MockPlatform[];
  reviews: MockReview[];
} {
  const rand = createRandom((opts.seed ^ 0x0fd70) >>> 0);
  const { today, zone } = opts;
  const byId = new Map(opts.patients.map((p) => [p.id, p]));
  // Adults' completed visits in the last 90 days, at least 4 days ago: each can name one review posted 0–14 days after it.
  const visits = opts.appointments
    .filter((a) => a.status === 'completed' && a.date >= addDays(today, -90) && a.date <= addDays(today, -4))
    .map((a) => ({ a, p: byId.get(a.patient_id) }))
    .filter((v): v is { a: Appointment; p: Patient } => v.p !== undefined && isAdult(v.p.date_of_birth, v.a.date))
    .sort((x, y) => x.a.id.localeCompare(y.a.id));
  const visitPool = rand.shuffle(visits);
  const invented = (): string => `${rand.pick(FIRST)} ${INITIALS[rand.int(0, INITIALS.length - 1)]}.`;
  const named = (): { author: string; date: LocalDate } | null => {
    const v = visitPool.pop();
    if (!v) return null;
    let date = addDays(v.a.date, rand.int(0, 14));
    if (date > addDays(today, -4)) date = addDays(today, -4);
    return { author: `${v.p.first_name} ${v.p.last_name.charAt(0)}.`, date };
  };

  const reviews: MockReview[] = [];
  let n = 0;
  const nextId = (): string => `rv_${String(++n).padStart(5, '0')}`;

  // The three recent ones first: no reply; the 2★ is named after a patient when there is one to name.
  const recent: { platform: ReviewPlatform; rating: number; daysAgo: number }[] = [
    { platform: 'google', rating: 2, daysAgo: 1 },
    { platform: 'facebook', rating: 5, daysAgo: 1 },
    { platform: 'yelp', rating: 4, daysAgo: 2 },
  ];
  const fixed = new Set<string>();
  for (const r of recent) {
    const date = addDays(today, -r.daysAgo);
    const v = r.rating <= 3 ? visitPool.find((x) => x.a.date >= addDays(date, -14) && x.a.date <= date) : undefined;
    if (v) visitPool.splice(visitPool.indexOf(v), 1);
    const id = nextId();
    fixed.add(id);
    reviews.push({ id, platform: r.platform, author: v ? `${v.p.first_name} ${v.p.last_name.charAt(0)}.` : invented(), rating: r.rating, body: bodyFor(rand, r.rating), posted_at: at(rand, date, zone), reply: null });
  }

  for (const seed of SEEDED_PLATFORMS) {
    const mine = reviews.filter((r) => r.platform === seed.key);
    const start = reviews.length;
    for (let i = mine.length; i < seed.count; i++) {
      // About one in ten in the last 90 days (4 to 90 days ago), the rest over the four years before.
      const recentish = rand.chance(0.1);
      let author = invented();
      let date = addDays(today, recentish ? -rand.int(4, 90) : -rand.int(91, 1460));
      if (recentish && rand.chance(1 / 3)) {
        const who = named();
        if (who) ({ author, date } = who);
      }
      reviews.push({ id: nextId(), platform: seed.key, author, rating: 5, body: '', posted_at: at(rand, date, zone), reply: null });
    }
    // Ratings: take the platform's deficit below all-fives from random five-star reviews, so the average is its own.
    let deficit = Math.round(seed.count * (5 - seed.rating)) - mine.reduce((d, r) => d + (5 - r.rating), 0);
    const pool = rand.shuffle(reviews.slice(start));
    while (deficit > 0 && pool.length > 0) {
      const r = pool.pop() as MockReview;
      const drop = Math.min(deficit, rand.pick([1, 1, 1, 1, 2, 3, 4]));
      r.rating = 5 - drop;
      deficit -= drop;
    }
  }

  const cutoff30 = zonedInstant(addDays(today, -30), '00:00', zone).getTime();
  for (const r of reviews) {
    if (fixed.has(r.id)) continue;
    r.body = bodyFor(rand, r.rating);
    // The 5% left unreplied are all older than 30 days, so only the three recent ones open approval items.
    const old = Date.parse(r.posted_at) < cutoff30;
    // About 97% of the reviews are over 30 days old, so 5% of all is a little over 5% of those.
    if (!old || rand.chance(1 - 0.05 / 0.97)) {
      r.reply = { body: rand.pick(r.rating >= 4 ? REPLIES_HIGH : REPLIES_LOW), at: new Date(Date.parse(r.posted_at) + rand.int(2, 30) * 3_600_000).toISOString() };
    }
  }

  const connected = new Set(SEEDED_PLATFORMS.map((p) => p.key));
  const platforms: MockPlatform[] = (['google', 'facebook', 'yelp', 'zocdoc', 'healthgrades', 'ratemds', 'vitals', 'trustpilot', 'nextdoor'] as const).map((key) => ({
    key,
    connected: connected.has(key),
    public_url: `https://reviews.example.com/${key}/atlantic-dental`,
    review_url: `https://reviews.example.com/${key}/atlantic-dental/write`,
  }));
  return { platforms, reviews };
}
