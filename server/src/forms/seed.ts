// The five lead forms every install starts with (FD-69), written once by key: a form staff edited, switched off or
// re-routed is never written over. New patient intake's key is the one the seeded site's form section links to.

import type { Db } from '../db/core.js';
import { nowIso } from '../lib/clock.js';
import type { FieldSpec } from './fields.js';

interface SeedForm {
  key: string;
  name: string;
  fields: FieldSpec[];
  team_key: string;
  reply: 'assistant' | 'team';
  first_text: string;
}

const f = (field: FieldSpec['field'], required = false): FieldSpec => ({ field, required });
const ACK = 'Hi {first_name}, thanks for reaching out to {practice}! ';

export const FORM_SEEDS: readonly SeedForm[] = [
  {
    key: 'new-patient',
    name: 'New patient intake',
    fields: [f('first_name', true), f('last_name', true), f('phone', true), f('email'), f('insurance_carrier'), f('preferred_time'), f('message')],
    team_key: 'front_office',
    reply: 'assistant',
    first_text: `${ACK}We'd love to see you. What days and times work best for your first visit? Reply STOP to opt out.`,
  },
  {
    key: 'contact',
    name: 'Contact us',
    fields: [f('first_name', true), f('last_name'), f('phone'), f('email'), f('message', true)],
    team_key: 'front_office',
    reply: 'assistant',
    first_text: `${ACK}We got your message. How can we help? Reply STOP to opt out.`,
  },
  {
    key: 'invisalign',
    name: 'Invisalign consult request',
    fields: [f('first_name', true), f('last_name', true), f('phone', true), f('email'), f('preferred_time'), f('message')],
    team_key: 'front_office',
    reply: 'assistant',
    first_text: `${ACK}Happy to set up an Invisalign consult. What days and times suit you? Reply STOP to opt out.`,
  },
  {
    key: 'insurance-check',
    name: 'Insurance check',
    fields: [f('first_name', true), f('last_name', true), f('phone'), f('email'), f('insurance_carrier', true), f('message')],
    team_key: 'billing',
    reply: 'team',
    first_text: `${ACK}Our billing team will check your plan and text you back. Reply STOP to opt out.`,
  },
  {
    key: 'records-request',
    name: 'Records request',
    fields: [f('first_name', true), f('last_name', true), f('phone'), f('email'), f('message')],
    team_key: 'front_office',
    reply: 'team',
    first_text: `${ACK}Our front office will follow up about your records. Reply STOP to opt out.`,
  },
];

/** Writes each seed form that is not there yet; the number written. */
export function seedForms(db: Db): number {
  const insert = db.prepare(
    `INSERT INTO site_forms (key, name, fields, team_key, reply, first_text, enabled, position, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?) ON CONFLICT (key) DO NOTHING`,
  );
  return db.transaction(() => {
    const at = nowIso();
    return FORM_SEEDS.reduce((n, s, i) => n + insert.run(s.key, s.name, JSON.stringify(s.fields), s.team_key, s.reply, s.first_text, i + 1, at, at).changes, 0);
  })();
}
