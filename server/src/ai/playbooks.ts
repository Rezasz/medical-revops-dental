import type { Category, Playbook, PlaybookInput } from '../contracts.js';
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
export const SEED_PLAYBOOKS: Record<Category, PlaybookInput> = {
  offplan: {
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
    `INSERT INTO playbooks (category, system_prompt, fields, opening_message, handover_message_to_lead,
       agent_message_template, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (category) DO NOTHING`,
  );
  db.transaction(() => {
    const now = nowIso();
    for (const [category, p] of Object.entries(SEED_PLAYBOOKS)) {
      insert.run(category, p.system_prompt, JSON.stringify(p.fields), p.opening_message, p.handover_message_to_lead, p.agent_message_template, now);
    }
  })();
}

export function savePlaybook(db: Db, category: Category, p: PlaybookInput): Playbook {
  db.prepare(
    `INSERT INTO playbooks (category, system_prompt, fields, opening_message, handover_message_to_lead,
       agent_message_template, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (category) DO UPDATE SET system_prompt = excluded.system_prompt, fields = excluded.fields,
       opening_message = excluded.opening_message, handover_message_to_lead = excluded.handover_message_to_lead,
       agent_message_template = excluded.agent_message_template, updated_at = excluded.updated_at`,
  ).run(category, p.system_prompt, JSON.stringify(p.fields), p.opening_message, p.handover_message_to_lead, p.agent_message_template, nowIso());
  return getPlaybook(db, category)!;
}
