import { FORM_FIELDS, type BookingApi, type FormField, type SchedulingRules, type SessionUser, type SiteForm, type SubmissionView } from '@contracts';
import type { Tone } from '../../../lib/format';
import { ago } from '../../suites/model';

// The Booking & forms tab's words and rows (plan FD-69 "The tab", PM consult 49), pure: who may write, the visit types'
// rows, the forms' rows, a submission's row and status chip, the embed box, and the form dialog's draft. Nothing here
// reads a clock, the DOM or the network: "now" is passed in (the server's, serverNow()).

export type SettingsType = BookingApi['GET /api/booking/settings']['res']['types'][number];
export type FormBody = BookingApi['PUT /api/forms/:id']['body'] & { key?: string };

/** The plan's words, each once. */
export const WORDS = {
  bookingTitle: 'Online booking',
  bookingSub: 'Live times from Dentrix. Choose which visits patients can book themselves.',
  planFirst: 'Needs a treatment plan first',
  emergencyNote: 'From the emergency reserve, released as your schedule sets',
  formsTitle: 'Lead-capture forms',
  formsSub: 'Every submission opens a conversation in the Inbox and gets a text within a minute.',
  newForm: 'New form',
  submissionsTitle: 'Latest submissions',
} as const;

/** "{minutes} min" */
const minutesText = (n: number): string => `${n} min`;
/** "routed to {team}" */
const routedTo = (team: string): string => `routed to ${team}`;

/**
 * Whether this person sees the tab's write controls: the type toggles, the allowed sites, New form, and a form's edit
 * and toggle. The server lets only an admin or the owner write them (auth/roles.ts isAdmin); everyone signed in reads.
 */
export function canWrite(user: SessionUser | null): boolean {
  if (user === null) return false;
  return user.kind === 'owner' || (user.kind === 'staff' && user.role === 'admin');
}

export interface TypeRow {
  type: string;
  label: string;
  minutes: string;
  note: string | null;
  /** patients may book it themselves now */
  on: boolean;
  /** the toggle shows: an online-bookable type, for a writer */
  toggle: boolean;
  /** not bookable online: drawn greyed, with no control */
  greyed: boolean;
}

/** The Online booking rows, in the server's order (the online types first). Only an ONLINE_BOOKABLE type has a toggle. */
export function typeRows(types: readonly SettingsType[], write: boolean): TypeRow[] {
  return types.map((t) => {
    const online = t.bookable_online;
    return {
      type: t.type,
      label: t.label,
      minutes: minutesText(t.minutes),
      note: !online ? WORDS.planFirst : t.emergency ? WORDS.emergencyNote : null,
      on: online && t.self_bookable,
      toggle: online && write,
      greyed: !online,
    };
  });
}

/** The rules to PUT back when one type's toggle is flipped: the whole rules as read, with that one flag changed. */
export function withSelfBookable(rules: SchedulingRules, type: string, on: boolean): SchedulingRules {
  return { ...rules, types: rules.types.map((r) => (r.type === type ? { ...r, self_bookable: on } : r)) };
}

export interface FormRow {
  id: number;
  name: string;
  path: string;
  routed: string;
  count: string;
  enabled: boolean;
  toggle: boolean;
  edit: boolean;
}

export function formRows(forms: readonly SiteForm[], write: boolean): FormRow[] {
  return forms.map((f) => ({
    id: f.id,
    name: f.name,
    path: `/forms/${f.key}`,
    routed: routedTo(f.team.name),
    count: `${f.submissions_30d} in 30 days`,
    enabled: f.enabled,
    toggle: write,
    edit: write,
  }));
}

/** A submission's chip words, by status. `with_team` names the team: "With {team}", or "With the team". */
export const STATUS_WORDS: Readonly<Record<SubmissionView['status'], string>> = {
  texted: 'Texted',
  booked: 'Booked',
  with_team: 'With {team}',
  blocked: 'Not texted',
  pending: 'Sending',
  failed: 'Failed',
};
const STATUS_TONE: Readonly<Record<SubmissionView['status'], Tone>> = {
  texted: 'green',
  booked: 'teal',
  with_team: 'navy',
  blocked: 'orange',
  pending: 'muted',
  failed: 'red',
};

export interface StatusChip {
  text: string;
  tone: Tone;
  /** the conversation it opens; null when the submission has none */
  href: string | null;
}

export function statusChip(s: SubmissionView): StatusChip {
  const text = s.status === 'with_team' ? STATUS_WORDS.with_team.replace('{team}', s.team ?? 'the team') : STATUS_WORDS[s.status];
  return { text, tone: STATUS_TONE[s.status], href: s.conversation_id === null ? null : `/inbox/${s.conversation_id}` };
}

export interface SubmissionRow {
  id: number;
  initial: string;
  name: string;
  form: string;
  ago: string;
  chip: StatusChip;
}

/** One Latest submissions row; `now` is the server's (serverNow()). */
export function submissionRow(s: SubmissionView, now: Date): SubmissionRow {
  const first = s.display_name.trim().charAt(0);
  return { id: s.id, initial: first === '' ? '?' : first.toUpperCase(), name: s.display_name, form: s.form, ago: ago(s.at, now), chip: statusChip(s) };
}

// ───────── the embed box ─────────

/** What the Copy button says after a try: the clipboard took it, or the text is selected for the keyboard. */
export const copyNote = (ok: boolean): string => (ok ? 'Copied' : 'Press Ctrl+C to copy');

/** The allowed sites as typed, one per line: each trimmed, blank lines dropped, in order. The server checks each. */
export const originsFromText = (text: string): string[] =>
  text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '');

/** The server's 400 for the allowed sites, beside the field: `origins.N` names the line (from 0); any other is words already. */
export function originsProblem(message: string): string {
  const at = /^origins\.(\d+)$/.exec(message);
  return at ? `Line ${Number(at[1]) + 1} is not an exact https address, such as https://www.example.com.` : message;
}

// ───────── the form dialog ─────────

/** The first text's limit, as forms/fields.ts FIRST_TEXT_MAX. */
const FIRST_TEXT_MAX = 320;
// As forms/fields.ts FORM_KEY.
const FORM_KEY = /^[a-z0-9][a-z0-9_-]{0,39}$/;

export const FIELD_LABELS: Readonly<Record<FormField, string>> = {
  first_name: 'First name',
  last_name: 'Last name',
  phone: 'Mobile phone',
  email: 'Email',
  message: 'Message',
  insurance_carrier: 'Insurance carrier',
  preferred_time: 'Preferred time',
  new_patient: 'New patient',
};

export interface FormDraft {
  name: string;
  /** the address, /forms/{key}; set on a new form only */
  key: string;
  fields: Record<FormField, { on: boolean; required: boolean }>;
  team_key: string;
  reply: 'assistant' | 'team';
  first_text: string;
}

const NEW_FORM_FIELDS: ReadonlySet<FormField> = new Set(['first_name', 'phone', 'message']);

/** The dialog's starting draft: a saved form as it is, or a new one asking a name, a phone and a message. */
export function draftFromForm(form: SiteForm | null, teams: readonly { key: string; name: string }[]): FormDraft {
  const fields = Object.fromEntries(
    FORM_FIELDS.map((f) => {
      const saved = form?.fields.find((x) => x.field === f);
      return [f, form ? { on: saved !== undefined, required: saved?.required ?? false } : { on: NEW_FORM_FIELDS.has(f), required: false }];
    }),
  ) as FormDraft['fields'];
  if (form) return { name: form.name, key: form.key, fields, team_key: form.team.key, reply: form.reply, first_text: form.first_text };
  return { name: '', key: '', fields, team_key: teams[0]?.key ?? '', reply: 'assistant', first_text: '' };
}

const askedFields = (d: FormDraft): { field: FormField; required: boolean }[] => FORM_FIELDS.filter((f) => d.fields[f].on).map((f) => ({ field: f, required: d.fields[f].required }));

/** Save is offered once the draft could pass the server's first checks; the server still decides. */
export function draftReady(d: FormDraft, creating: boolean): boolean {
  const asked = askedFields(d);
  const text = d.first_text.trim();
  return (
    d.name.trim() !== '' &&
    (!creating || FORM_KEY.test(d.key)) &&
    asked.some((f) => f.field === 'phone' || f.field === 'email') &&
    d.team_key !== '' &&
    text.length >= 1 &&
    text.length <= FIRST_TEXT_MAX
  );
}

/** The body for POST /api/forms (with the key) or PUT /api/forms/:id (without one). */
export function draftBody(d: FormDraft, creating: boolean): FormBody {
  const body = { name: d.name.trim(), fields: askedFields(d), team_key: d.team_key, reply: d.reply, first_text: d.first_text.trim() };
  return creating ? { key: d.key, ...body } : body;
}

/** A form's address from its name: lowercase letters and digits, words joined by hyphens, at most 40 characters. */
export function keyFromName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, 40)
    .replace(/-+$/, '');
}

/** "57/320" */
export const firstTextCount = (text: string): string => `${text.length}/${FIRST_TEXT_MAX}`;

const HIT_WORDS: Readonly<Record<string, string>> = {
  amount: 'A price or an amount',
  diagnosis: 'A diagnosis',
  necessity: '“You need” and a treatment',
  guarantee: 'A promise about coverage or results',
  impersonation: 'Claiming to be a person',
};

/** A 422 `guardrail` answer's message is the outbound detector's keys, comma-joined: each as words. */
export const hitWords = (message: string): string[] =>
  message
    .split(',')
    .map((k) => k.trim())
    .filter((k) => k !== '')
    .map((k) => HIT_WORDS[k] ?? k);
