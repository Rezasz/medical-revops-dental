import { describe, expect, it } from 'vitest';
import type { ConversationRow } from '../contracts.js';
import { ACTIONS, actionsFor } from './catalog.js';

const AT = '2026-11-10T17:00:00.000Z';
const conversation = (over: Partial<ConversationRow>): ConversationRow => ({
  id: 1,
  kind: 'patient',
  channel: 'sms',
  address: '+16025550142',
  patient_id: null,
  identity: 'verified',
  ops_type: null,
  ops_ref: null,
  title: null,
  payload: {},
  status: 'open',
  snoozed_until: null,
  priority: 'normal',
  team_id: null,
  assignee_id: null,
  assistant: 'on',
  assistant_paused_until: null,
  promise_kind: null,
  promise_due_at: null,
  promise_breached_at: null,
  last_inbound_at: null,
  last_outbound_at: null,
  last_activity_at: AT,
  created_at: AT,
  updated_at: AT,
  ...over,
});

const KINDS: Record<string, 'read' | 'write'> = {
  add_note: 'write',
  add_label: 'write',
  set_priority: 'write',
  hand_off: 'write',
  check_insurance_participation: 'read',
  find_slots: 'read',
  register_new_patient: 'write',
  verify_identity: 'read',
  text_number_on_file: 'write',
  get_patient_overview: 'read',
  book_slot: 'write',
  reschedule_visit: 'write',
  cancel_visit: 'write',
  confirm_visit: 'write',
  add_to_waitlist: 'write',
  create_records_request: 'write',
  knowledge_lookup: 'read',
  record_treatment_reason: 'write',
  hold_slot: 'write',
};

/** Every property name anywhere in a JSON schema. */
function propertyNames(schema: unknown): string[] {
  if (Array.isArray(schema)) return schema.flatMap(propertyNames);
  if (typeof schema !== 'object' || schema === null) return [];
  const own = 'properties' in schema && typeof schema.properties === 'object' && schema.properties !== null ? Object.keys(schema.properties) : [];
  return [...own, ...Object.values(schema).flatMap(propertyNames)];
}

describe('the catalog', () => {
  it('declares each action once, with its kind, a description and a strict input', () => {
    expect(Object.fromEntries(Object.entries(ACTIONS).map(([key, def]) => [key, def.kind]))).toEqual(KINDS);
    for (const [key, def] of Object.entries(ACTIONS)) {
      expect(def.name).toBe(key);
      expect(def.description.length).toBeGreaterThan(20);
      // The model never names a patient: no input has a patient_id, and an unknown field is refused.
      expect(Object.keys(def.input.shape)).not.toContain('patient_id');
      expect(def.input.safeParse({ ...Object.fromEntries(Object.keys(def.input.shape).map((k) => [k, undefined])), patient_id: 'pat_1' }).success, key).toBe(false);
    }
  });

  it('actionsFor offers the allowed actions with JSON schemas, and nothing on operations items', () => {
    const offered = actionsFor(conversation({ identity: 'verified' }));
    expect(offered.length).toBeGreaterThan(10);
    for (const a of offered) {
      expect(a.description).toBe(ACTIONS[a.name]!.description);
      expect(a.input_schema).toMatchObject({ type: 'object' });
      expect(propertyNames(a.input_schema)).not.toContain('patient_id');
    }
    const slots = offered.find((a) => a.name === 'find_slots')!.input_schema as { properties: Record<string, unknown>; required?: string[] };
    expect(Object.keys(slots.properties).sort()).toEqual(['exclude_slot_ids', 'from', 'prefer', 'to', 'type']);
    expect(slots.required).toEqual(['type']);
    expect(actionsFor(conversation({ kind: 'operations', channel: null, address: null, ops_type: 'exception', identity: 'unknown' }))).toEqual([]);
    // WhatsApp and voice are phone channels by name; web chat is not.
    expect(actionsFor(conversation({ channel: 'whatsapp', identity: 'unknown' })).map((a) => a.name)).toContain('register_new_patient');
    expect(actionsFor(conversation({ channel: 'voice', identity: 'unknown' })).map((a) => a.name)).toContain('register_new_patient');
    expect(actionsFor(conversation({ channel: 'webchat', identity: 'unverified', address: 'visitor-1' })).map((a) => a.name)).toContain('text_number_on_file');
  });
});
