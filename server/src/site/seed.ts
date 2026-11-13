// The website's first content (FD-67): seven pages published as version 1 by the system, the theme, and one website
// document per page. Pages are written once, on an install with no site page at all, so a boot never undoes an
// admin's change; the theme is written only when there is none. The copy is plain, names no price, promises no
// coverage or outcome and diagnoses nothing; the demo review is labelled an example on the page (html.ts). The team's
// names are invented except on the Atlantic install, where they come from its staff seed. The team section shows the
// clinical team only: the office manager is the assistant's named human contact (atlanticSetup's human_name), and a
// "name, title" line for that person in the site's text, which the assistant reads as knowledge, is a sign-off that
// detectOutbound flags as impersonation.

import { seedWebchatChannel } from '../channels/seed.js';
import type { Db } from '../db/core.js';
import type { PageContent, SiteSection, SiteTheme } from '../contracts.js';
import { ATLANTIC_SEED_KEY, ATLANTIC_STAFF } from '../seed/atlantic.js';
import { syncSiteKnowledge } from './knowledge.js';
import { insertPage, seedSiteTheme } from './store.js';

export const SITE_SEED_THEME: SiteTheme = { primary: '#0F766E', accent: '#F59E0B', font: 'rounded', mark: 'tooth' };

type TeamMember = Extract<SiteSection, { kind: 'team' }>['members'][number];

/** The roles the team page shows, in order, with the line under each. */
const TEAM_ROLES: readonly { match: RegExp; bio: string }[] = [
  { match: /dentist/i, bio: 'Has cared for Phoenix families for many years, and explains each step before it starts.' },
  { match: /hygienist/i, bio: 'Keeps cleanings gentle and unhurried, and is happy to show an easier way to floss.' },
];

/** The team off the Atlantic install: invented people. */
const INVENTED_TEAM: readonly TeamMember[] = [
  { name: 'Dr. Mara Okafor', role: 'Dentist', bio: TEAM_ROLES[0]!.bio },
  { name: 'Tessa Lund', role: 'Hygienist (RDH)', bio: TEAM_ROLES[1]!.bio },
];

const booking = (id: string): SiteSection => ({
  id,
  kind: 'booking_band',
  title: 'Ready when you are',
  text: 'Pick a time online, or chat with us and we can look for one together.',
  button_label: 'Book a visit',
});

const review = (id: string): SiteSection => ({
  id,
  kind: 'reviews_quote',
  quote: 'Everyone was kind, and they explained each step before they started. Booking took a minute.',
  attribution: 'A patient',
  rating_line: 'Five stars',
});

export const SITE_SEED_PAGES: readonly { key: string; path: string; nav_label: string; content: PageContent }[] = [
  {
    key: 'home',
    path: '/',
    nav_label: 'Home',
    content: {
      sections: [
        {
          id: 's1',
          kind: 'hero',
          headline: 'Gentle dental care in Phoenix',
          text: 'Checkups, cleanings and same-week visits for the whole family, with a team that explains every step.',
          button_label: 'Book a visit',
          button_action: 'book',
          art: 'smile',
        },
        {
          id: 's2',
          kind: 'services',
          title: 'How we can help',
          items: [
            { name: 'Checkups and cleanings', text: 'A gentle cleaning and a look at how your teeth and gums are doing.' },
            { name: 'Fillings and crowns', text: 'Repairs that match your teeth, explained before we begin.' },
            { name: 'Invisalign', text: 'Clear, removable aligners, starting with a consult.' },
            { name: 'Emergency visits', text: 'Call us first. We look for a same-day time.' },
            { name: "Children's dentistry", text: 'Friendly first visits that keep young patients at ease.' },
            { name: 'Whitening', text: 'Ask at your checkup which option suits your smile.' },
          ],
        },
        review('s3'),
        booking('s4'),
      ],
      seo: { title: 'Gentle dental care in Phoenix', description: 'Checkups, cleanings, Invisalign and emergency visits for the whole family in Phoenix.' },
    },
  },
  {
    key: 'new_patients',
    path: '/new-patients',
    nav_label: 'New patients',
    content: {
      sections: [
        {
          id: 's1',
          kind: 'hero',
          headline: 'New patients welcome',
          text: 'A first visit is a checkup and cleaning, X-rays when they are due, and time to talk about your goals.',
          button_label: 'Book a first visit',
          button_action: 'book',
          art: 'chair',
        },
        {
          id: 's2',
          kind: 'faq',
          title: 'Before your first visit',
          items: [
            { q: 'What should I bring?', a: 'A photo ID, your insurance card if any, and a list of the medicines you take.' },
            { q: 'How early should I arrive?', a: 'About ten minutes before your time, so there is room for the forms.' },
            { q: 'Can I fill in the forms before I come?', a: 'Yes. The forms below take a few minutes and save time at the desk.' },
          ],
        },
        { id: 's3', kind: 'form', form_key: 'new-patient', title: 'New patient forms', text: 'Fill these in before your visit to save time at the desk.', button_label: 'Start the forms' },
        booking('s4'),
      ],
      seo: { title: 'New patients', description: 'What to expect at a first visit, what to bring, and the forms to fill in before you come.' },
    },
  },
  {
    key: 'emergency',
    path: '/emergency',
    nav_label: 'Emergency',
    content: {
      sections: [
        {
          id: 's1',
          kind: 'hero',
          headline: 'Dental emergency? Call us first',
          text: 'Call as soon as you can and we look for a same-day time. With trouble breathing or swallowing, call emergency services now.',
          button_label: 'Call now',
          button_action: 'call',
          art: 'sunrise',
        },
        {
          id: 's2',
          kind: 'faq',
          title: 'While you wait',
          items: [
            { q: 'A tooth knocked out?', a: 'Hold it by the crown, not the root, keep it moist in milk, and call us right away.' },
            { q: 'A broken tooth or a lost filling?', a: 'Rinse with warm water, keep any pieces, and call us for the next opening.' },
            { q: 'After hours?', a: 'Call the office line. The message there says who to reach.' },
          ],
        },
        { id: 's3', kind: 'contact', title: 'Reach us', text: 'Calls during opening hours come straight to the front desk.', show_hours: true, show_directions: true },
      ],
      seo: { title: 'Dental emergencies', description: 'What to do while you wait, and how to reach us for a same-day time.' },
    },
  },
  {
    key: 'invisalign',
    path: '/invisalign',
    nav_label: 'Invisalign',
    content: {
      sections: [
        {
          id: 's1',
          kind: 'hero',
          headline: 'Straighter teeth with clear aligners',
          text: 'Invisalign uses a series of clear, removable aligners. A consult shows whether they suit your smile and how long treatment may take.',
          button_label: 'Book a consult',
          button_action: 'book',
          art: 'smile',
        },
        {
          id: 's2',
          kind: 'faq',
          title: 'Invisalign questions',
          items: [
            { q: 'Do the aligners show?', a: 'They are clear and hard to notice in most light.' },
            { q: 'How often do I wear them?', a: 'Most of the day and night, taking them out to eat and to brush.' },
            { q: 'Can I ask about Invisalign in the chat?', a: 'Yes. The chat answers general questions and can book a consult.' },
          ],
        },
        booking('s3'),
      ],
      seo: { title: 'Invisalign clear aligners', description: 'Clear, removable aligners, starting with a consult to see whether they suit your smile.' },
    },
  },
  {
    key: 'insurance',
    path: '/insurance',
    nav_label: 'Insurance',
    content: {
      sections: [
        {
          id: 's1',
          kind: 'hero',
          headline: 'Insurance and payment',
          text: 'We work with many PPO plans and send claims for you. Ask us to check your plan before your visit.',
          button_label: 'Ask about your plan',
          button_action: 'chat',
          art: 'tooth',
        },
        {
          id: 's2',
          kind: 'insurance',
          title: 'Plans we work with',
          text: 'This list changes from time to time. What a plan pays depends on the plan, so ask us to check yours.',
          carriers: ['Delta Dental', 'MetLife', 'Cigna', 'Aetna', 'Guardian', 'United Concordia'],
          ask_in_chat: true,
        },
        {
          id: 's3',
          kind: 'faq',
          title: 'Payment questions',
          items: [
            { q: 'Do you send the claim?', a: 'Yes, we send the claim to your plan for you.' },
            { q: 'No insurance?', a: 'Ask the front desk about payment options for your visit.' },
          ],
        },
      ],
      seo: { title: 'Insurance and payment', description: 'The PPO plans we work with, and how to ask us to check yours before a visit.' },
    },
  },
  {
    key: 'team',
    path: '/team',
    nav_label: 'Meet the team',
    content: {
      sections: [
        {
          id: 's1',
          kind: 'hero',
          headline: 'Meet the team',
          text: 'A small team that knows patients by name and takes the time to listen.',
          button_label: 'Book a visit',
          button_action: 'book',
          art: 'chair',
        },
        { id: 's2', kind: 'team', title: 'Our team', members: [...INVENTED_TEAM] },
        review('s3'),
      ],
      seo: { title: 'Meet the team', description: 'The dentist and hygienist who look after you.' },
    },
  },
  {
    key: 'contact',
    path: '/contact',
    nav_label: 'Contact',
    content: {
      sections: [
        {
          id: 's1',
          kind: 'contact',
          title: 'Visit or call',
          text: 'Visitor parking is behind the building. Call, chat with us, or get directions below.',
          show_hours: true,
          show_directions: true,
        },
        {
          id: 's2',
          kind: 'faq',
          title: 'Getting here',
          items: [
            { q: 'Where do I park?', a: 'Visitor parking is behind the building.' },
            { q: 'Is the office wheelchair accessible?', a: 'Yes, from the parking lot to every room.' },
          ],
        },
      ],
      seo: { title: 'Contact and directions', description: 'Our address, phone, opening hours and directions.' },
    },
  },
];

/** On the Atlantic install, its dentist and hygienist from the staff seed; elsewhere, invented ones. */
function teamFor(db: Db): TeamMember[] {
  if (db.prepare('SELECT 1 FROM settings WHERE key = ?').get(ATLANTIC_SEED_KEY) === undefined) return [...INVENTED_TEAM];
  const team: TeamMember[] = [];
  for (const role of TEAM_ROLES) {
    const m = ATLANTIC_STAFF.find((s) => role.match.test(s.title));
    if (m) team.push({ name: `${m.first_name} ${m.last_name}`.trim(), role: m.title, bio: role.bio });
  }
  return team.length > 0 ? team : [...INVENTED_TEAM];
}

const withTeam = (c: PageContent, members: TeamMember[]): PageContent => ({
  ...c,
  sections: c.sections.map((s) => (s.kind === 'team' ? { ...s, members } : s)),
});

/**
 * The site's seed, every boot: the webchat channel when there is none (channels/seed.ts); the theme when there is
 * none; the seven pages and their documents only when the site has no page at all (an archived one counts). Returns
 * the pages written.
 */
export function seedSite(db: Db): { pages: number } {
  seedWebchatChannel(db);
  return db
    .transaction((): { pages: number } => {
      seedSiteTheme(db, SITE_SEED_THEME);
      if (db.prepare('SELECT 1 FROM site_pages LIMIT 1').get() !== undefined) return { pages: 0 };
      const team = teamFor(db);
      SITE_SEED_PAGES.forEach((p, i) => {
        const id = insertPage(db, { key: p.key, path: p.path, nav_label: p.nav_label, position: i + 1, content: withTeam(p.content, team) });
        syncSiteKnowledge(db, id);
      });
      return { pages: SITE_SEED_PAGES.length };
    })
    .immediate();
}
