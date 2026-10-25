import type { Category, InventoryListing, LeadSource, LeadStatus } from '../contracts.js';
import { insertLead, insertMessage, saveCollected, updateLeadFields, type Db } from '../db/index.js';

/**
 * Demo leads (LD-26): made-up people asking about real listings, so the app can be shown with the real
 * inventory. Scripted, not written by the model: no tokens, and the same listing always reads the same way.
 * They are stored with demo = 1, which keeps them away from WhatsApp, Bitrix, push and the reports.
 */

export interface DemoMessage {
  direction: 'in' | 'out';
  author: 'lead' | 'ai';
  text: string;
  created_at: string;
}

export interface DemoLead {
  source: LeadSource;
  external_id: string;
  name: string;
  phone: string;
  category: Category;
  status: LeadStatus;
  listing_ref: string | null;
  collected: Record<string, string>;
  summary: string | null;
  created_at: string;
  listing_id: string;
  messages: DemoMessage[];
}

const NAMES = [
  'Omar Haddad', 'Priya Nair', 'James Whitfield', 'Fatima Al Marzouqi', 'Dmitry Volkov',
  'Aisha Rahman', 'Lucas Moreau', 'Mei Lin', 'Hassan Qureshi', 'Sofia Rossi',
  'Ahmed Saleh', 'Emily Carter', 'Ravi Menon', 'Layla Khoury', 'Thomas Becker',
  'Nadia Petrova', 'Yusuf Demir', 'Chloe Martin', 'Karim Mansour', 'Anna Kowalski',
];

// 4 new, 8 chatting, 4 qualified, 3 needs_agent, 1 lost, mixed so the list looks like a real week.
const STATUSES: LeadStatus[] = [
  'new', 'chatting', 'qualified', 'chatting', 'needs_agent', 'new', 'chatting', 'qualified', 'lost', 'chatting',
  'needs_agent', 'chatting', 'new', 'qualified', 'chatting', 'needs_agent', 'chatting', 'qualified', 'new', 'chatting',
];

const CATEGORY: Record<string, Category> = { offplan: 'offplan', sale: 'secondary', rent: 'rental' };

const aed = (n: number): string => `AED ${Math.round(n).toLocaleString('en-US')}`;
/** "AED 2.2M", "AED 95K": how people write a budget. */
const aedShort = (n: number): string =>
  n >= 1_000_000 ? `AED ${Number((n / 1_000_000).toFixed(2))}M` : `AED ${Math.round(n / 1000)}K`;
const roundTo = (n: number, step: number): number => Math.round(n / step) * step;

interface Facts {
  what: string;
  beds: string;
  type: string;
  place: string;
  name: string;
  /** "Creek Bay" or "Creek Vista in Creek Bay": a project named after its area is not said twice */
  at: string;
  price: number | null;
  rent: number | null;
  size: string | null;
  furnishing: string | null;
  plan: string | null;
  handover: string | null;
}

function factsOf(l: InventoryListing): Facts {
  const beds = l.is_studio || l.bedrooms === 0 ? 'studio' : l.bedrooms ? `${l.bedrooms}-bedroom` : '';
  const type = (l.property_type ?? 'property').toLowerCase();
  const place = l.sub_community ?? l.community ?? l.emirate ?? 'Dubai';
  const rent = l.annual_rent ?? (l.segment === 'rent' && l.rent_frequency === 'yearly' ? l.price : null);
  const pct = (n: number | null, what: string) => (n ? `${Math.round(n)}% ${what}` : null);
  const plan = [pct(l.down_payment_pct, 'down'), pct(l.pre_handover_pct, 'during construction'), pct(l.handover_pct, 'on handover'), pct(l.post_handover_pct, 'after handover')]
    .filter(Boolean)
    .join(', ');
  const hd = l.handover_date ? new Date(l.handover_date) : null;
  return {
    what: [beds, type].filter(Boolean).join(' '),
    beds: beds || 'any size',
    type,
    place,
    name: l.project_name ?? l.building ?? place,
    at: (l.project_name ?? l.building ?? place) === place ? place : `${l.project_name ?? l.building} in ${place}`,
    price: l.price,
    rent,
    size: l.area_sqft ? `${Math.round(l.area_sqft).toLocaleString('en-US')} sqft` : null,
    furnishing: l.furnishing ? l.furnishing.replace(/_/g, ' ').replace(/^semi /, 'semi-') : null,
    plan: plan || null,
    handover: hd && !Number.isNaN(hd.getTime()) ? `Q${Math.floor(hd.getUTCMonth() / 3) + 1} ${hd.getUTCFullYear()}` : null,
  };
}

interface Script {
  /** lead, ai, lead, ai … ; a new lead has said only the first line */
  turns: string[];
  /** fields known after the first reply (chatting) and after the whole chat (qualified) */
  early: Record<string, string>;
  full: Record<string, string>;
  summary: string;
}

const join = (...parts: (string | null | false)[]): string => parts.filter(Boolean).join(' ');

function offplanScript(f: Facts, l: InventoryListing, first: string, full: string, v: number): Script {
  const price = f.price ? aed(f.price) : 'the launch price';
  const budget = f.price ? aedShort(roundTo(f.price * 1.1, 50_000)) : 'AED 2M';
  const purpose = v % 2 === 0 ? 'investment' : 'living';
  return {
    turns: [
      v % 2 === 0
        ? `Hi, I'm interested in ${f.at}. Can you send me the price and payment plan?`
        : `Hello, is the ${f.what} in ${f.name === f.place ? f.place : `${f.name}, ${f.place}`} still available? What is the payment plan?`,
      join(
        `Hi ${first}, thanks for your interest in ${f.name}${l.developer_name ? ` by ${l.developer_name}` : ''}!`,
        `The ${f.what} is ${price}${f.plan ? `, paid ${f.plan}` : ''}${f.handover ? `, with handover in ${f.handover}` : ''}.`,
        'Is this for investment or to live in?',
      ),
      purpose === 'investment' ? 'Mainly investment, I would rent it out.' : 'To live in with my family.',
      join(f.size ? `Good choice, the unit is ${f.size}.` : 'Good choice.', 'What budget do you have in mind, and how many bedrooms?'),
      `Up to ${budget}, ${l.is_studio || l.bedrooms === 0 ? 'a studio is fine' : l.bedrooms ? `${l.bedrooms} bedroom${l.bedrooms > 1 ? 's' : ''}` : 'flexible on size'}.`,
      'Thanks! When are you planning to buy?',
      'Within the next 3 months.',
      `Perfect, ${first}. I have what I need: one of our agents will call you with the floor plans and the latest availability.`,
    ],
    early: { name: full, purpose },
    full: { name: full, purpose, area_or_project: f.name === f.place ? f.place : `${f.name}, ${f.place}`, budget_aed: budget, bedrooms: f.beds, ...(f.plan ? { payment_plan: f.plan } : {}), timeline: 'within 3 months' },
    summary: `${first} wants a ${f.what} in ${f.name === f.place ? f.place : `${f.name} (${f.place})`} for ${purpose}; budget up to ${budget}; buying within 3 months.`,
  };
}

function secondaryScript(f: Facts, l: InventoryListing, first: string, full: string, v: number): Script {
  const price = f.price ? aed(f.price) : 'the asking price';
  const budget = f.price ? aedShort(roundTo(f.price * 1.05, 50_000)) : 'AED 2M';
  const cash = v % 2 === 0;
  const when = v % 3 === 0 ? 'within a month' : 'in about 2 months';
  return {
    turns: [
      v % 2 === 0
        ? `Hi, I saw your listing for the ${f.what} in ${f.place} at ${price}. Is it still available?`
        : `Hello, can I arrange a viewing for the ${f.what} in ${l.building ? `${l.building}, ` : ''}${f.place}?`,
      join(
        `Hi ${first}, thanks for your enquiry! Yes, the ${f.what} in ${f.place} is available at ${price}${f.size ? `, ${f.size}` : ''}${f.furnishing ? `, ${f.furnishing}` : ''}.`,
        'Are you buying with cash or a mortgage?',
      ),
      cash ? 'Cash.' : 'Mortgage, I already have a pre-approval.',
      `Good to know. Is ${f.price ? aedShort(f.price) : 'that'} within your budget, or should I also share similar options?`,
      `My budget is up to ${budget}, and I'm hoping to move ${when}.`,
      'Noted! Can I have your full name for the viewing booking?',
      `${full}.`,
      `Thank you, ${first}. An agent will contact you today to book the viewing.`,
    ],
    early: { name: full, cash_or_mortgage: cash ? 'cash' : 'mortgage' },
    full: {
      name: full,
      cash_or_mortgage: cash ? 'cash' : 'mortgage',
      ...(cash ? {} : { mortgage_pre_approved: 'yes' }),
      area_or_community: f.place,
      property_type: f.type,
      bedrooms: f.beds,
      budget_aed: budget,
      move_in_timeline: when,
    },
    summary: `${first} wants to buy a ${f.what} in ${f.place} with ${cash ? 'cash' : 'a pre-approved mortgage'}; budget up to ${budget}; moving ${when}.`,
  };
}

function rentalScript(f: Facts, l: InventoryListing, first: string, full: string, v: number): Script {
  const rent = f.rent ? aed(f.rent) : 'the asking rent';
  const budget = f.rent ? aedShort(roundTo(f.rent * 1.05, 5_000)) : 'AED 100K';
  const move = v % 2 === 0 ? 'from the 1st of next month' : 'in about 6 weeks';
  const cheques = v % 2 === 0 ? '4' : '2';
  const occupants = v % 2 === 0 ? 'a couple' : 'one person';
  return {
    turns: [
      v % 2 === 0
        ? `Hi, is the ${f.what} in ${f.place} for ${rent} a year still available?`
        : `Hello, I'm interested in renting the ${f.what} in ${l.building ? `${l.building}, ` : ''}${f.place}. When can I view it?`,
      join(
        `Hi ${first}, thanks for your enquiry! The ${f.what} in ${f.place} is available for ${rent} a year${f.furnishing ? `, ${f.furnishing}` : ''}.`,
        'When would you like to move in?',
      ),
      v % 2 === 0 ? 'From the 1st of next month.' : 'In about 6 weeks.',
      'Noted. How many cheques would you prefer, and who will be living there?',
      v % 2 === 0 ? '4 cheques. Me and my wife.' : '2 cheques, just me.',
      `Thanks! And is your budget around ${f.rent ? aedShort(f.rent) : 'that'} a year?`,
      `Yes, up to ${budget}.`,
      `Perfect, ${first}. An agent will call you to arrange the viewing.`,
    ],
    early: { name: full, move_in_date: move },
    full: { name: full, move_in_date: move, area: f.place, bedrooms: f.beds, yearly_budget_aed: budget, property_type: f.type, cheques, occupants },
    summary: `${first} wants to rent a ${f.what} in ${f.place} ${move}; up to ${budget} a year in ${cheques} cheques; ${occupants}.`,
  };
}

const SCRIPTS = { offplan: offplanScript, secondary: secondaryScript, rental: rentalScript } as const;

/** Off-plan, ready and rental listings taken in turn, so the 20 leads cover the inventory evenly. */
function interleave(listings: InventoryListing[]): InventoryListing[] {
  const groups = ['offplan', 'sale', 'rent'].map((s) => listings.filter((l) => l.segment === s));
  const rest = listings.filter((l) => !l.segment || !(l.segment in CATEGORY));
  const out: InventoryListing[] = [];
  for (let i = 0; groups.some((g) => i < g.length); i += 1) {
    for (const g of groups) {
      const l = g[i];
      if (l) out.push(l);
    }
  }
  return [...out, ...rest];
}

function sourceOf(url: string | null, i: number): LeadSource {
  if (url?.includes('propertyfinder')) return 'propertyfinder';
  if (url?.includes('bayut')) return 'bayut';
  return i % 2 === 0 ? 'bayut' : 'propertyfinder';
}

/** 20 leads over the listings (reused in turn when there are fewer than 20); none when there are no listings. */
export function buildDemoLeads(listings: InventoryListing[], now: Date): DemoLead[] {
  const pool = interleave(listings);
  if (pool.length === 0) return [];
  const batch = now.getTime().toString(36);
  let newSeen = 0;
  return STATUSES.map((status, i) => {
    const l = pool[i % pool.length]!;
    const category = CATEGORY[l.segment ?? ''] ?? 'secondary';
    const full = NAMES[i]!;
    const first = full.split(' ')[0]!;
    const script = SCRIPTS[category as keyof typeof SCRIPTS](factsOf(l), l, first, full, i);
    // New leads came in the last few hours; the rest are spread over the last 9 days.
    const ageMin = status === 'new' ? 15 + 45 * newSeen++ : 180 + i * 640;
    let created = now.getTime() - ageMin * 60_000;
    // Older chats move back to 19:xx Dubai time when they would fall at night (a chat lasts under 30 minutes).
    const hour = (new Date(created).getUTCHours() + 4) % 24;
    if (status !== 'new' && (hour < 9 || hour >= 21)) created -= ((hour - 19 + 24) % 24) * 3_600_000;
    const turns =
      status === 'new'
        ? script.turns.slice(0, 1)
        : status === 'chatting'
          ? script.turns.slice(0, 4)
          : status === 'lost'
            ? [script.turns[0]!, script.turns[1]!, 'Thanks, but I have already found something else.', `Understood, ${first}. If you look again, just message us here.`]
            : script.turns;
    // Replies within a minute, the lead taking a few minutes between answers.
    let at = created;
    const messages = turns.map((text, n): DemoMessage => {
      if (n > 0) at += (n % 2 === 1 ? 1 : 4 + (i % 5)) * 60_000;
      const lead = n % 2 === 0;
      return { direction: lead ? 'in' : 'out', author: lead ? 'lead' : 'ai', text, created_at: new Date(at).toISOString() };
    });
    const qualified = status === 'qualified' || status === 'needs_agent';
    return {
      source: sourceOf(l.url, i),
      external_id: `demo-${batch}-${i + 1}`,
      name: full,
      phone: `+971500000${100 + i}`,
      category,
      status,
      listing_ref: l.reference_number ?? l.title,
      // A lost lead left before answering anything but its name.
      collected: qualified ? script.full : status === 'new' ? {} : status === 'lost' ? { name: full } : script.early,
      summary: qualified ? script.summary : null,
      created_at: new Date(created).toISOString(),
      listing_id: l.id,
      messages,
    };
  });
}

export function countDemoLeads(db: Db): number {
  return db.prepare('SELECT COUNT(*) FROM leads WHERE demo = 1').pluck().get() as number;
}

/** Writes the batch in one transaction; 0 when demo leads are already there (checked inside it, so two calls cannot both write). */
export function insertDemoLeads(db: Db, leads: DemoLead[]): number {
  return db.transaction(() => {
    if (countDemoLeads(db) > 0) return 0;
    for (const d of leads) {
      const lead = insertLead(db, {
        source: d.source,
        external_id: d.external_id,
        phone: d.phone,
        name: d.name,
        category: d.category,
        status: d.status,
        listing_ref: d.listing_ref,
        raw_payload: { demo: true, listing_id: d.listing_id },
        demo: true,
        created_at: d.created_at,
      });
      if (!lead) throw new Error(`demo lead ${d.external_id} already exists`);
      if (Object.keys(d.collected).length > 0) saveCollected(db, lead.id, d.collected);
      updateLeadFields(db, lead.id, { summary: d.summary, opening_sent_at: d.messages[1]?.created_at ?? d.created_at });
      // Last, so updated_at ends on the last message like a real chat.
      for (const m of d.messages) insertMessage(db, { lead_id: lead.id, ...m });
    }
    return leads.length;
  })();
}

/** Deletes every demo lead with its messages and events (the trigger allows that for demo leads only). */
export function removeDemoLeads(db: Db): number {
  return db.transaction(() => {
    const demo = 'SELECT id FROM leads WHERE demo = 1';
    db.prepare(`DELETE FROM messages WHERE lead_id IN (${demo})`).run();
    db.prepare(`DELETE FROM lead_events WHERE lead_id IN (${demo})`).run();
    return db.prepare('DELETE FROM leads WHERE demo = 1').run().changes;
  })();
}
