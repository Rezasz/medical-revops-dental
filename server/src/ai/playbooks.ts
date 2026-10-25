import { BUILT_IN_CATEGORIES, MAX_LEAD_TYPES, type BuiltInCategory, type Category, type NewPlaybookRequest, type Playbook, type PlaybookInput } from '../contracts.js';
import { getPlaybook, nowIso, type Db } from '../db/index.js';

const STYLE = `Be warm and brief. Ask one or two questions per message, never a questionnaire.
Use the property search tools to show up to 3 matching options as soon as you know enough, and use what the lead says about them to fill the remaining fields.
If the contact name on record looks right, confirm it rather than asking again.`;

const AGENT_MESSAGE = `New {category} lead for you: {lead_name} ({lead_phone})
Source: {source} · Listing: {listing_ref}

{summary}

WhatsApp: {wa_link}
Lead Desk: {app_link}`;

const HANDOVER_TO_LEAD = `Thanks {lead_name}! {agent_first_name} from our team will take it from here and contact you shortly.`;

/** Initial playbooks (spec §8 table). The admin edits them; seeding never overwrites. */
export const SEED_PLAYBOOKS: Record<BuiltInCategory, PlaybookInput> = {
  offplan: {
    label: 'Off-plan',
    when_to_use: 'Buying from a developer: a new or not yet finished project, often with a payment plan.',
    active: true,
    system_prompt: `You help people buy off-plan property in Dubai: new projects sold by developers.
Find out the area or project they like, their budget in AED, bedrooms, and whether it is an investment or to live in. Payment plan preferences and timeline are useful but optional.
${STYLE}`,
    fields: [
      { key: 'area_or_project', label: 'Area or project', required: true },
      { key: 'budget_aed', label: 'Budget (AED)', required: true },
      { key: 'bedrooms', label: 'Bedrooms', required: true },
      { key: 'purpose', label: 'Investment or living', required: true },
      { key: 'name', label: 'Name', required: true },
      { key: 'payment_plan', label: 'Payment plan', required: false },
      { key: 'timeline', label: 'Timeline', required: false },
    ],
    opening_message: `Hi {lead_name}, thanks for your interest in {listing_ref}! I can share prices, payment plans and similar projects. Is this for investment or to live in?`,
    handover_message_to_lead: HANDOVER_TO_LEAD,
    agent_message_template: AGENT_MESSAGE,
  },
  secondary: {
    label: 'Secondary',
    when_to_use: 'Buying a ready, finished property from its current owner.',
    active: true,
    system_prompt: `You help people buy ready (secondary market) property in Dubai.
Find out the area or community, property type, bedrooms, budget in AED, and whether they pay cash or with a mortgage. Mortgage pre-approval and move-in timeline are useful but optional.
${STYLE}`,
    fields: [
      { key: 'area_or_community', label: 'Area or community', required: true },
      { key: 'property_type', label: 'Property type', required: true },
      { key: 'bedrooms', label: 'Bedrooms', required: true },
      { key: 'budget_aed', label: 'Budget (AED)', required: true },
      { key: 'cash_or_mortgage', label: 'Cash or mortgage', required: true },
      { key: 'name', label: 'Name', required: true },
      { key: 'mortgage_pre_approved', label: 'Mortgage pre-approved', required: false },
      { key: 'move_in_timeline', label: 'Move-in timeline', required: false },
    ],
    opening_message: `Hi {lead_name}, thanks for your enquiry about {listing_ref}! Happy to help. Are you buying with cash or a mortgage?`,
    handover_message_to_lead: HANDOVER_TO_LEAD,
    agent_message_template: AGENT_MESSAGE,
  },
  rental: {
    label: 'Rental',
    when_to_use: 'Renting a home or apartment, yearly or monthly.',
    active: true,
    system_prompt: `You help people rent property in Dubai.
Find out the area, bedrooms, yearly budget in AED and move-in date. Property type, number of cheques and who will live there are useful but optional.
${STYLE}`,
    fields: [
      { key: 'area', label: 'Area', required: true },
      { key: 'bedrooms', label: 'Bedrooms', required: true },
      { key: 'yearly_budget_aed', label: 'Yearly budget (AED)', required: true },
      { key: 'move_in_date', label: 'Move-in date', required: true },
      { key: 'name', label: 'Name', required: true },
      { key: 'property_type', label: 'Property type', required: false },
      { key: 'cheques', label: 'Number of cheques', required: false },
      { key: 'occupants', label: 'Who will live there', required: false },
    ],
    opening_message: `Hi {lead_name}, thanks for your enquiry about {listing_ref}! When would you like to move in?`,
    handover_message_to_lead: HANDOVER_TO_LEAD,
    agent_message_template: AGENT_MESSAGE,
  },
};

/** Inserts the seed playbook of every category that has none. Called once at startup. */
export function ensureSeedPlaybooks(db: Db): void {
  const insert = db.prepare(
    `INSERT INTO playbooks (category, label, when_to_use, active, built_in, sort_order, system_prompt, fields,
       opening_message, handover_message_to_lead, agent_message_template, updated_at)
     VALUES (?, ?, ?, 1, 1, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (category) DO NOTHING`,
  );
  db.transaction(() => {
    const now = nowIso();
    BUILT_IN_CATEGORIES.forEach((category, i) => {
      const p = SEED_PLAYBOOKS[category];
      insert.run(category, p.label, p.when_to_use, i + 1, p.system_prompt, JSON.stringify(p.fields), p.opening_message, p.handover_message_to_lead, p.agent_message_template, now);
    });
  })();
}

/** Updates an existing type. A built-in type stays active whatever the input says. Null if there is no such type. */
export function savePlaybook(db: Db, category: Category, p: PlaybookInput): Playbook | null {
  const res = db
    .prepare(
      `UPDATE playbooks SET label = ?, when_to_use = ?, active = CASE WHEN built_in = 1 THEN 1 ELSE ? END,
         system_prompt = ?, fields = ?, opening_message = ?, handover_message_to_lead = ?, agent_message_template = ?,
         updated_at = ?
       WHERE category = ?`,
    )
    .run(
      p.label,
      p.when_to_use,
      p.active ? 1 : 0,
      p.system_prompt,
      JSON.stringify(p.fields),
      p.opening_message,
      p.handover_message_to_lead,
      p.agent_message_template,
      nowIso(),
      category,
    );
  return res.changes === 0 ? null : getPlaybook(db, category);
}

/** A key from the type's name: "Holiday homes" → holiday_homes; holiday_homes_2 when taken. */
export function keyFromLabel(label: string, taken: ReadonlySet<string>): string {
  let base = label
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!/^[a-z]/.test(base)) base = `type_${base}`.replace(/_+$/, '');
  base = base.slice(0, 26).replace(/_+$/, '');
  if (base.length < 2) base = 'type';
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) if (!taken.has(`${base}_${n}`)) return `${base}_${n}`;
}

/** A first draft the admin then edits; same tone and handover as the built-in playbooks. */
export function starterPlaybook(req: NewPlaybookRequest): PlaybookInput {
  return {
    label: req.label,
    when_to_use: req.when_to_use,
    active: true,
    system_prompt: `You help Dubai property leads of the type "${req.label}": ${req.when_to_use}
Find out what exactly they are looking for, the area, their budget in AED and their timeline.
${STYLE}`,
    fields: [
      { key: 'requirement', label: 'What they are looking for', required: true },
      { key: 'area', label: 'Area', required: true },
      { key: 'budget_aed', label: 'Budget (AED)', required: true },
      { key: 'name', label: 'Name', required: true },
      { key: 'timeline', label: 'Timeline', required: false },
    ],
    opening_message: `Hi {lead_name}, thanks for your enquiry! What are you looking for?`,
    handover_message_to_lead: HANDOVER_TO_LEAD,
    agent_message_template: AGENT_MESSAGE,
  };
}

export type CreatePlaybookResult = { ok: true; playbook: Playbook } | { ok: false; error: 'too_many_types' | 'name_taken' };

/** Adds a type at the end of the list with a starter playbook. */
export function createPlaybook(db: Db, req: NewPlaybookRequest): CreatePlaybookResult {
  return db.transaction((): CreatePlaybookResult => {
    const rows = db.prepare('SELECT category, label FROM playbooks').all() as { category: string; label: string }[];
    if (rows.length >= MAX_LEAD_TYPES) return { ok: false, error: 'too_many_types' };
    if (rows.some((r) => r.label.trim().toLowerCase() === req.label.trim().toLowerCase())) return { ok: false, error: 'name_taken' };
    const category = keyFromLabel(req.label, new Set(rows.map((r) => r.category)));
    const p = starterPlaybook(req);
    db.prepare(
      `INSERT INTO playbooks (category, label, when_to_use, active, built_in, sort_order, system_prompt, fields,
         opening_message, handover_message_to_lead, agent_message_template, updated_at)
       VALUES (?, ?, ?, 1, 0, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM playbooks), ?, ?, ?, ?, ?, ?)`,
    ).run(category, p.label, p.when_to_use, p.system_prompt, JSON.stringify(p.fields), p.opening_message, p.handover_message_to_lead, p.agent_message_template, nowIso());
    return { ok: true, playbook: getPlaybook(db, category)! };
  })();
}
