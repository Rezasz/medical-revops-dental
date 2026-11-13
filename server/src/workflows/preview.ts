// The audience preview that switching a cadence on requires (spec §6.5 "Turning on outreach"). It runs enrolment and
// writes nothing: the count, the first batch (min(daily_cap, count), 10 shown), who is left out and why, the fields
// the practice cannot fill yet, and a token bound to the workflow's key, these exact settings and 15 real minutes.
// `status: on`, and a PUT while on, need that token (routes/workflows.ts). A token never reaches a log or an audit row.

import { createHash, createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import type { CadenceSettings, PreviewMember, WorkflowPreview } from '../contracts.js';
import type { AppDeps } from '../deps.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { realNowMs } from '../lib/clock.js';
import { channelOf, enrolment } from './cadence.js';
import { openingText, willDial } from './call.js';
import { patientName } from './live.js';
import { resolveContacts } from './runs.js';
import { practiceValues, stepBody } from './templates.js';
import { cadenceSettingsSchema, type AudienceDef, type WorkflowRecord } from './types.js';

export const TOKEN_TTL_MS = 15 * 60_000;
export const PREVIEW_SHOWN = 10;

/** HKDF-SHA256 of the settings key with info `workflow-preview`: 32 bytes used for nothing else (as FD-29's slotKey). */
function previewKey(settingsKey: Buffer): Buffer {
  return Buffer.from(hkdfSync('sha256', settingsKey, Buffer.alloc(0), 'workflow-preview', 32));
}

/** sha256 of the settings as the schema parses them: the schema fixes the key order, so equal settings hash equal. */
export function settingsHash(settings: unknown): string {
  return createHash('sha256').update(JSON.stringify(cadenceSettingsSchema.parse(settings))).digest('hex');
}

const mac = (key: Buffer, workflowKey: string, hash: string, expires: number): Buffer =>
  createHmac('sha256', key).update(`${workflowKey}|${hash}|${expires}`).digest();

/** A token for this key and these settings, valid for 15 minutes of real time: `<expires ms>.<hmac, base64url>`. */
export function issuePreviewToken(settingsKey: Buffer, workflowKey: string, settings: CadenceSettings): { token: string; expires_at: string } {
  const expires = realNowMs() + TOKEN_TTL_MS;
  const sig = mac(previewKey(settingsKey), workflowKey, settingsHash(settings), expires).toString('base64url');
  return { token: `${expires}.${sig}`, expires_at: new Date(expires).toISOString() };
}

/** `ok` for a token issued for exactly this key and these settings in the last 15 real minutes; anything else is stale. */
export function checkPreviewToken(settingsKey: Buffer, workflowKey: string, settings: CadenceSettings, token: string): 'ok' | 'stale' {
  const m = /^(\d{1,16})\.([A-Za-z0-9_-]{1,64})$/.exec(token);
  if (!m) return 'stale';
  const expires = Number(m[1]);
  // The canonical encoding is compared, not the decoded bytes: decoding drops the last character's 2 spare bits, so
  // a token with them changed would otherwise pass as the same MAC.
  const given = Buffer.from(m[2] as string);
  const want = Buffer.from(mac(previewKey(settingsKey), workflowKey, settingsHash(settings), expires).toString('base64url'));
  if (given.length !== want.length || !timingSafeEqual(given, want)) return 'stale';
  if (realNowMs() > expires) return 'stale';
  return 'ok';
}

/** The audience fields the settings' templates use that the practice cannot fill now (e.g. a pay link with no PMS). */
export function unavailableFields(deps: AppDeps, settings: CadenceSettings, audience: AudienceDef): string[] {
  const missing = audience.unavailableFields?.(deps) ?? [];
  if (missing.length === 0) return [];
  const texts = settings.steps.flatMap((s) =>
    s.kind === 'task' ? [] : s.kind === 'call' ? [s.fallback.template, s.fallback.template_es ?? ''] : [s.template, s.template_es ?? '', s.subject ?? ''],
  );
  return missing.filter((f) => texts.some((t) => t.includes(`{${f}}`))).sort();
}

/**
 * The preview of these settings for the workflow. Writes nothing. `settings` are already checked (checkCadenceSettings);
 * a message shows the member's own first name and language, the practice's values and each audience field's sample.
 */
export function previewCadence(deps: AppDeps, wf: WorkflowRecord, settings: CadenceSettings, audience: AudienceDef, now: Date): WorkflowPreview {
  const db = deps.db;
  const cadence = { ...wf, settings };
  const { eligible, excluded } = enrolment(db, cadence, audience, now);
  const batch = Math.min(settings.daily_cap, eligible.length);
  const values = { ...practiceValues(db), ...Object.fromEntries((audience.fields ?? []).map((f) => [f, f.replace(/_/g, ' ')])) };
  const first_batch: PreviewMember[] = eligible.slice(0, Math.min(batch, PREVIEW_SHOWN)).map(({ member, start }) => {
    const step = settings.steps.find((s) => s.id === start.step_id);
    const due_at = new Date(Math.max(start.due_at.getTime(), now.getTime())).toISOString();
    const name = member.patient_id !== null ? patientName(db, member.patient_id) : null;
    if (!step || step.kind === 'task') return { patient_id: member.patient_id, name, step_id: start.step_id, channel: 'task', message: null, skipped: null, due_at };
    const run = { subject_kind: audience.subject, patient_id: member.patient_id, conversation_id: member.conversation_id };
    // The engine's own resolver: the step goes on its first contact, an opted-out channel having fallen to the other.
    const { contacts, language, blocked } = resolveContacts(db, run, channelOf(step));
    const first = contacts[0];
    // Only when every contact is opted out, which enrolment already leaves out.
    const skipped = blocked === 'opted_out' ? 'opted_out' : null;
    const filled = { ...values, first_name: member.first_name ?? '' };
    // A call step is a call when a phone line is ready and this patient can be called, else the text it falls back to.
    const calls = step.kind === 'call' && !skipped && willDial(deps, run);
    const message = skipped ? null : calls ? openingText(cadence.kind, language ?? member.language, filled) : stepBody(step, language ?? member.language, filled);
    return { patient_id: member.patient_id, name, step_id: start.step_id, channel: calls ? 'call' : (first?.channel ?? 'sms'), message, skipped, due_at };
  });
  const { token, expires_at } = issuePreviewToken(parseSettingsKey(deps.env.SETTINGS_KEY), wf.key, settings);
  return {
    count: eligible.length,
    batch,
    first_batch,
    excluded,
    daily_cap: settings.daily_cap,
    unavailable_fields: unavailableFields(deps, settings, audience),
    token,
    expires_at,
  };
}
