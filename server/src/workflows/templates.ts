// A cadence's settings checked at every save and seed (spec §6.5, §11.1 "Creating workflows"): the schema, the audience
// and its params, the steps' order and timing, and every template. A template uses only the shared fields and the
// audience's own, in single braces; carries STOP; fits its channel; and, filled with sample values, passes FD-27's
// outbound guardrails, so no amount, diagnosis or "I'm {human_name}" can be saved. Every issue is listed with its path,
// so one 400 names them all. Issues carry paths, codes and field names, never a value.

import { parsePhoneNumberFromString } from 'libphonenumber-js/max';
import type { z } from 'zod';
import type { GuardrailId } from '../assistant/guardrails/cards.js';
import { detectOutbound, type OutboundKey } from '../assistant/guardrails/detect.js';
import { getScenario } from '../assistant/scenarios.js';
import { getAssistantSettings, humanFirstName } from '../assistant/settings.js';
import { TEMPLATE_FIELDS, type CadenceSettings, type CadenceStep, type SettingsIssue } from '../contracts.js';
import type { Db } from '../db/core.js';
import { fillTemplate } from '../lib/template.js';
import { getPracticeProfile } from '../practice/profile.js';
import { offsetOf } from './plan.js';
import { cadenceSettingsSchema, type AudienceDef } from './types.js';

/** Settings refused: the route answers 400 invalid_settings with these issues. */
export class SettingsError extends Error {
  override name = 'SettingsError';
  constructor(readonly issues: SettingsIssue[]) {
    super('invalid_settings');
  }
}

const pathOf = (path: readonly PropertyKey[]): string => path.map(String).join('.');

/** A zod refusal as issues: a bound is out_of_range, anything else invalid. */
export function zodIssues(error: z.ZodError, prefix: readonly PropertyKey[] = []): SettingsIssue[] {
  return error.issues.map((i) => ({
    path: pathOf([...prefix, ...i.path]) || 'settings',
    code: i.code === 'too_small' || i.code === 'too_big' ? 'out_of_range' : 'invalid',
  }));
}

/**
 * The practice's phone as a patient reads it: (602) 555-0100 at home, +44 20 … abroad. A private copy of
 * gate/optOut.ts's; its home is lib/phone.ts's readablePhone (FD-94), where a follow-up moves it.
 */
function readablePhone(e164: string): string {
  const parsed = parsePhoneNumberFromString(e164);
  if (!parsed) return e164;
  return parsed.countryCallingCode === '1' ? parsed.formatNational() : parsed.formatInternational();
}

/** The shared fields' values for a send or a sample: the practice's name and phone, and the human contact's first name. */
export function practiceValues(db: Db): Record<string, string> {
  const profile = getPracticeProfile(db);
  return { practice_name: profile.name, practice_phone: readablePhone(profile.phone), human_name: humanFirstName(getAssistantSettings(db)) };
}

/** The template a patient gets: template_es for a Spanish patient when it is set, else the template. */
export function templateFor(texts: { template: string; template_es?: string | undefined }, language: string | null): string {
  return language === 'es' && texts.template_es !== undefined && texts.template_es !== '' ? texts.template_es : texts.template;
}

/** A message, assistant or call step's body for a patient, filled. A task step has none. */
export function stepBody(step: CadenceStep, language: string | null, values: Record<string, string>): string {
  if (step.kind === 'task') return '';
  return fillTemplate(templateFor(step.kind === 'call' ? step.fallback : step, language), values);
}

/** The outbound guardrail each refusal names (FD-27's cards). */
const CARD_OF: Readonly<Record<OutboundKey, GuardrailId>> = {
  amount: 'money',
  diagnosis: 'clinical',
  necessity: 'clinical',
  guarantee: 'clinical',
  impersonation: 'person_request',
};

const SMS_MAX = 480;
const EMAIL_MAX = 4000;
const SUBJECT_MAX = 120;
const STOP = /\bSTOP\b/;
/** `{name}`, and doubled or broken braces around a name, which fill would leave showing. */
const TOKEN = /\{+([^{}\s]{0,48})\}+/g;

function checkText(
  text: string,
  path: string,
  o: { max: number; stop: boolean; allowed: ReadonlySet<string>; samples: Record<string, string>; humanName: string },
  issues: SettingsIssue[],
): void {
  if (text.length < 1 || text.length > o.max) issues.push({ path, code: 'too_long' });
  for (const m of text.matchAll(TOKEN)) {
    const name = m[1] as string;
    if (m[0] !== `{${name}}` || !o.allowed.has(name)) {
      issues.push({ path, code: 'unknown_placeholder', field: name });
      return;
    }
  }
  // fillTemplate leaves any other brace showing ("{ first_name }", "{first_name", "first_name}"): with every allowed
  // {name} taken out, no brace may remain (PM consult 27).
  if (/[{}]/.test(text.replace(/\{([a-z_]+)\}/g, (m, name: string) => (o.allowed.has(name) ? '' : m)))) {
    issues.push({ path, code: 'unknown_placeholder' });
    return;
  }
  if (o.stop && !STOP.test(text)) {
    issues.push({ path, code: 'stop_line_required' });
    return;
  }
  const hit = detectOutbound(fillTemplate(text, o.samples), { humanName: o.humanName })[0];
  if (hit) issues.push({ path, code: 'template_flagged', card: CARD_OF[hit.key] });
}

const teamExists = (db: Db, key: string): boolean => db.prepare('SELECT 1 FROM teams WHERE key = ?').get(key) !== undefined;

/** The cadence settings, parsed, or a SettingsError listing every issue. */
export function checkCadenceSettings(db: Db, raw: unknown, audiences: readonly AudienceDef[]): { settings: CadenceSettings; audience: AudienceDef } {
  const parsed = cadenceSettingsSchema.safeParse(raw);
  if (!parsed.success) throw new SettingsError(zodIssues(parsed.error));
  const settings = parsed.data;
  const audience = audiences.find((a) => a.key === settings.audience.key);
  if (!audience) throw new SettingsError([{ path: 'audience.key', code: 'invalid' }]);
  const issues: SettingsIssue[] = [];
  try {
    audience.parse(settings.audience.params);
  } catch {
    issues.push({ path: 'audience.params', code: 'out_of_range' });
  }

  const fields = audience.fields ?? [];
  const humanName = practiceValues(db).human_name as string;
  const samples: Record<string, string> = {
    ...practiceValues(db),
    first_name: 'Alex',
    ...Object.fromEntries(fields.map((f) => [f, f.replace(/_/g, ' ')])),
  };
  const allowed = new Set([...TEMPLATE_FIELDS, ...fields]);
  const ids = new Set<string>();
  let last: number | null = null;
  settings.steps.forEach((step, i) => {
    const at = `steps.${i}`;
    if (ids.has(step.id)) issues.push({ path: `${at}.id`, code: 'invalid' });
    ids.add(step.id);
    const hourly = 'hours' in step.timing;
    if (hourly !== (audience.anchor === 'instant')) issues.push({ path: `${at}.timing`, code: 'invalid' });
    else {
      const offset = offsetOf(step);
      if (last !== null && offset <= last) issues.push({ path: `${at}.timing`, code: 'offsets_order' });
      last = offset;
    }
    const text = { stop: true, allowed, samples, humanName };
    if (step.kind === 'task') {
      if (!teamExists(db, step.team_key)) issues.push({ path: `${at}.team_key`, code: 'unknown_team' });
      return;
    }
    if (step.kind === 'call') {
      checkText(step.fallback.template, `${at}.fallback.template`, { ...text, max: SMS_MAX }, issues);
      if (step.fallback.template_es !== undefined) checkText(step.fallback.template_es, `${at}.fallback.template_es`, { ...text, max: SMS_MAX }, issues);
      return;
    }
    const max = step.channel === 'email' ? EMAIL_MAX : SMS_MAX;
    checkText(step.template, `${at}.template`, { ...text, max }, issues);
    if (step.template_es !== undefined) checkText(step.template_es, `${at}.template_es`, { ...text, max }, issues);
    if (step.subject !== undefined) checkText(step.subject, `${at}.subject`, { ...text, max: SUBJECT_MAX, stop: false }, issues);
    if (step.kind === 'assistant' && !getScenario(db, step.scenario_key)) issues.push({ path: `${at}.scenario_key`, code: 'unknown_scenario' });
  });
  if (settings.on_exhausted && !teamExists(db, settings.on_exhausted.team_key)) issues.push({ path: 'on_exhausted.team_key', code: 'unknown_team' });
  if (issues.length > 0) throw new SettingsError(issues);
  return { settings, audience };
}
