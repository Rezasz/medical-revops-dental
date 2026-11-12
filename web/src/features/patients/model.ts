// The Patients screen's pure parts: the URL, the status text and tones, the edit form and its patch, error wording.
// Types come from FD-19's contract through @contracts; nothing here touches the DOM or the network.

import { PATIENT_FILTERS, type PatientFilter, type PatientLabel, type PatientListItem, type PatientRecord, type PatientsApi } from '@contracts';
import { ApiError, errorMessage } from '../../lib/api';
import { money, shortDate, type Tone } from '../../lib/format';

type LocalDate = PatientRecord['patient']['date_of_birth'];
export type AppointmentType = NonNullable<PatientListItem['next_visit']>['type'];
export type Channel = PatientRecord['patient']['preferred_channel'];
export type Language = PatientRecord['patient']['preferred_language'];

// ------------------------------------------------------------------------------------------------ the URL

export interface PatientsQuery {
  q: string;
  filter: PatientFilter;
  /** the patient whose panel is open */
  open: string | null;
}

/** Reads the screen's state back from the URL; an unknown filter (a stale link) reads as all. */
export function queryFromSearch(search: URLSearchParams): PatientsQuery {
  const filter = search.get('filter') ?? '';
  return {
    q: search.get('q') ?? '',
    filter: (PATIENT_FILTERS as readonly string[]).includes(filter) ? (filter as PatientFilter) : 'all',
    open: search.get('open') || null,
  };
}

/** '?q=…&filter=…&open=…' with the empty ones (and the default filter) left out; '' when none is left. */
export function searchFromQuery(q: PatientsQuery): string {
  const params = new URLSearchParams();
  if (q.q.trim()) params.set('q', q.q);
  if (q.filter !== 'all') params.set('filter', q.filter);
  if (q.open) params.set('open', q.open);
  const s = params.toString();
  return s ? `?${s}` : '';
}

export const FILTER_CHIPS: readonly { filter: PatientFilter; label: string }[] = [
  { filter: 'all', label: 'All' },
  { filter: 'recall_due', label: 'Recall due' },
  { filter: 'overdue_90', label: '90+ days overdue' },
  { filter: 'balance_30', label: 'Balance 31–60' },
  { filter: 'balance_60', label: 'Balance 61–90' },
  { filter: 'balance_90', label: 'Balance 90+' },
  { filter: 'open_treatment', label: 'Open treatment' },
  { filter: 'new', label: 'New patients' },
  { filter: 'ahcccs_va', label: 'AHCCCS / VA' },
  { filter: 'dormant', label: 'Dormant' },
];

// ------------------------------------------------------------------------------------------------ status text

export type StatusTone = 'danger' | 'accent' | 'success' | 'muted';

/** Calendar days from `from` to `to` (negative when `to` is earlier), on plain YYYY-MM-DD strings. */
function daysBetween(from: LocalDate, to: LocalDate): number {
  const at = (d: LocalDate) => {
    const [y, m, day] = d.split('-').map(Number);
    return Date.UTC(y ?? 0, (m ?? 1) - 1, day ?? 1);
  };
  return Math.round((at(to) - at(from)) / 86_400_000);
}

/** A recall due within this many days reads "Due <date>"; further out is up to date. */
const DUE_SOON_DAYS = 30;

/** The Recall column, in the contract's order: new, booked, overdue, due today, due soon, up to date, none. */
export function recallStatus(item: Pick<PatientListItem, 'labels' | 'recall'>, today: LocalDate): { text: string; tone: StatusTone } {
  if (item.labels.includes('new-patient')) return { text: 'New patient', tone: 'accent' };
  const recall = item.recall;
  if (!recall) return { text: '—', tone: 'muted' };
  if (recall.booked) return { text: 'Booked', tone: 'success' };
  const ahead = daysBetween(today, recall.due);
  if (ahead < 0) return { text: `${-ahead} ${ahead === -1 ? 'day' : 'days'} overdue`, tone: 'danger' };
  if (ahead === 0) return { text: 'Due today', tone: 'accent' };
  if (ahead <= DUE_SOON_DAYS) return { text: `Due ${shortDate(recall.due, today)}`, tone: 'accent' };
  return { text: 'Up to date', tone: 'success' };
}

// A Record, so a new appointment type fails the typecheck here until it has a label.
export const APPOINTMENT_TYPE_LABELS: Record<AppointmentType, string> = {
  prophy: 'cleaning',
  perio_maint: 'perio maintenance',
  new_patient_exam: 'new exam',
  emergency: 'emergency',
  crown_prep: 'crown prep',
  crown_seat: 'crown seat',
  implant_crown: 'implant crown',
  bridge: 'bridge',
  denture: 'denture',
  filling: 'filling',
  root_canal: 'root canal',
  extraction: 'extraction',
  consult: 'consult',
};

/** 'Nov 12 · cleaning', with the year in another year; 'None scheduled' without a visit. */
export function nextVisitText(v: PatientListItem['next_visit'], today: LocalDate): string {
  return v ? `${shortDate(v.date, today)} · ${APPOINTMENT_TYPE_LABELS[v.type]}` : 'None scheduled';
}

// ------------------------------------------------------------------------------------------------ labels

/** The tags to show: recall-90 or recall-30 stand in for the plain recall-due they come with. */
export function visibleLabels(labels: readonly PatientLabel[]): PatientLabel[] {
  const specific = labels.includes('recall-90') || labels.includes('recall-30');
  return labels.filter((l) => !(l === 'recall-due' && specific) && !(l === 'recall-30' && labels.includes('recall-90')));
}

export function labelTone(label: PatientLabel): StatusTone {
  switch (label) {
    case 'recall-30':
    case 'recall-90':
    case 'ar-30':
    case 'ar-60':
    case 'ar-90':
    case 'eligibility-exception':
    case 'prior-auth-ahcccs':
    case 'prior-auth-va':
      return 'danger';
    case 'recall-due':
    case 'treatment-open':
      return 'accent';
    case 'new-patient':
      return 'success';
    case 'dormant':
      return 'muted';
  }
}

export const LABEL_TEXT: Record<PatientLabel, string> = {
  'recall-due': 'Recall due',
  'recall-30': '30+ days overdue',
  'recall-90': '90+ days overdue',
  'ar-30': 'Balance 31–60',
  'ar-60': 'Balance 61–90',
  'ar-90': 'Balance 90+',
  'treatment-open': 'Open treatment',
  'eligibility-exception': 'Eligibility issue',
  'prior-auth-ahcccs': 'AHCCCS prior auth',
  'prior-auth-va': 'VA authorization',
  'new-patient': 'New patient',
  dormant: 'Dormant',
};

/** The shared Tag's tone for a status tone. */
export const TAG_TONES: Record<StatusTone, Tone> = { danger: 'red', accent: 'navy', success: 'green', muted: 'muted' };

export const PLAN_TYPE_LABELS = { ppo: 'PPO', hmo: 'HMO', ahcccs: 'AHCCCS', va: 'VA' } as const;

// ------------------------------------------------------------------------------------------------ practice record

/** '2 items · $1,840.00', or 'None'. */
export function openTreatmentText(t: PatientRecord['practice']['open_treatment']): string {
  return t.count > 0 ? `${t.count} ${t.count === 1 ? 'item' : 'items'} · ${money(t.cents)}` : 'None';
}

/** The total and the oldest bucket that holds anything: '$420.00 · 61–90 days'; 'None' when nothing is owed. */
export function balanceText(b: PatientRecord['practice']['balance']): string {
  if (!b || b.total_cents <= 0) return 'None';
  const oldest = b.d90_plus > 0 ? '90+ days' : b.d61_90 > 0 ? '61–90 days' : b.d31_60 > 0 ? '31–60 days' : b.d0_30 > 0 ? '0–30 days' : null;
  return oldest ? `${money(b.total_cents)} · ${oldest}` : money(b.total_cents);
}

// ------------------------------------------------------------------------------------------------ editing

export const CHANNEL_OPTIONS: { value: Channel; label: string }[] = [
  { value: 'sms', label: 'SMS' },
  { value: 'email', label: 'Email' },
  { value: 'phone', label: 'Phone call' },
  { value: 'whatsapp', label: 'WhatsApp' },
];

export const LANGUAGE_OPTIONS: { value: Language; label: string }[] = [
  { value: 'en', label: 'English' },
  { value: 'es', label: 'Spanish' },
  { value: 'fa', label: 'Persian' },
];

export interface EditForm {
  phone: string;
  email: string;
  preferred_channel: Channel;
  preferred_language: Language;
  contact_prefs: { sms: boolean; email: boolean; phone: boolean };
}

export function formFromRecord(r: PatientRecord): EditForm {
  const p = r.patient;
  return {
    phone: p.phone ?? '',
    email: p.email ?? '',
    preferred_channel: p.preferred_channel,
    preferred_language: p.preferred_language,
    contact_prefs: { ...p.contact_prefs },
  };
}

/** The contact details the form has emptied although the patient has one: Dentrix is where those are removed. */
export function emptiedFields(r: PatientRecord, f: EditForm): ('phone' | 'email')[] {
  const emptied: ('phone' | 'email')[] = [];
  if (r.patient.phone && !f.phone.trim()) emptied.push('phone');
  if (r.patient.email && !f.email.trim()) emptied.push('email');
  return emptied;
}

/** A phone as far as can be told here: '(480) 555-0182', '480-555-0182' and '+14805550182' are one number. Dentrix and the server do the real normalising. */
export function phoneKey(input: string): string {
  let raw = input.trim().replace(/[\s().-]/g, '');
  if (raw.startsWith('00')) raw = `+${raw.slice(2)}`;
  if (raw.startsWith('+')) return raw;
  if (/^[2-9]\d{9}$/.test(raw)) return `+1${raw}`;
  if (/^1[2-9]\d{9}$/.test(raw)) return `+${raw}`;
  return raw;
}

/** Only what changed, ready for PATCH /api/patients/:id; null when nothing did. Names and date of birth are never in it. */
export function editPatch(r: PatientRecord, f: EditForm): PatientsApi['PATCH /api/patients/:id']['body'] | null {
  const was = formFromRecord(r);
  const patch: PatientsApi['PATCH /api/patients/:id']['body'] = {};
  // A phone or an email can be changed, not cleared: an emptied one is left out.
  const phone = f.phone.trim();
  // Compared as a number, not as text: the same number in another format is no change (it would be a no-op write and an audit row).
  if (phone && phoneKey(phone) !== phoneKey(was.phone)) patch.phone = phone;
  const email = f.email.trim();
  if (email && email !== was.email) patch.email = email;
  if (f.preferred_channel !== was.preferred_channel) patch.preferred_channel = f.preferred_channel;
  if (f.preferred_language !== was.preferred_language) patch.preferred_language = f.preferred_language;
  const prefs: NonNullable<typeof patch.contact_prefs> = {};
  for (const key of ['sms', 'email', 'phone'] as const) if (f.contact_prefs[key] !== was.contact_prefs[key]) prefs[key] = f.contact_prefs[key];
  if (Object.keys(prefs).length > 0) patch.contact_prefs = prefs;
  return Object.keys(patch).length > 0 ? patch : null;
}

/**
 * The form after the record under it changed (a conflict, a refetch): every field the user has not edited moves to the
 * fresh value, so a save sends only what they changed against the fresh record.
 */
export function rebaseForm(form: EditForm, was: PatientRecord, now: PatientRecord): EditForm {
  const before = formFromRecord(was);
  const after = formFromRecord(now);
  const prefs = { ...form.contact_prefs };
  for (const key of ['sms', 'email', 'phone'] as const) if (form.contact_prefs[key] === before.contact_prefs[key]) prefs[key] = after.contact_prefs[key];
  return {
    phone: phoneKey(form.phone) === phoneKey(before.phone) ? after.phone : form.phone,
    email: form.email.trim() === before.email ? after.email : form.email,
    preferred_channel: form.preferred_channel === before.preferred_channel ? after.preferred_channel : form.preferred_channel,
    preferred_language: form.preferred_language === before.preferred_language ? after.preferred_language : form.preferred_language,
    contact_prefs: prefs,
  };
}

/** What the save of an edit does with the answer. `send` is the PATCH; resolves to the error text, or null when saved. */
export async function saveEdit(send: () => Promise<PatientRecord>, then: { onSaved: (record: PatientRecord) => void; onStale: () => void }): Promise<string | null> {
  try {
    then.onSaved(await send());
    return null;
  } catch (err) {
    // A conflict means Dentrix changed the patient; any other failure may still have written part of the edit (FD-19
    // updates, then sets the contact preference). Either way, fetch the copy a retry is measured against.
    then.onStale();
    return apiErrorText(err);
  }
}

/** Where the "Added to Dentrix" message shows: the record sheet covers a toast, so on a phone it goes inside the sheet. */
export function addNoticeHome(split: boolean, openId: string | null): 'toast' | 'sheet' {
  return !split && openId !== null ? 'sheet' : 'toast';
}

/** Runs `go` with the query as it is when the pause ends, so a chip or row clicked meanwhile stands. Returns the cancel. */
export function startSearchPause(text: string, getQuery: () => PatientsQuery, go: (next: PatientsQuery) => void, ms: number): () => void {
  const t = setTimeout(() => go({ ...getQuery(), q: text }), ms);
  return () => clearTimeout(t);
}

// ------------------------------------------------------------------------------------------------ errors

const ERROR_TEXT: Record<string, string> = {
  // The edit form has already taken the fresh copy (rebaseForm), so a reload would only lose the user's edits.
  conflict: "Dentrix changed this patient while you were editing. The form now shows Dentrix's copy with your changes kept. Check it and save again.",
  pms_unavailable: "Dentrix isn't connected right now.",
  pms_error: 'Dentrix returned an error. Try again in a minute.',
  invalid_args: "Dentrix didn't accept these details.",
  not_found: 'This patient is no longer in Dentrix.',
  dentrix_only: 'Change this in Dentrix.',
};

/** FD-19's error codes in plain sentences; anything else in lib/api's wording. Never carries patient details. */
export function apiErrorText(err: unknown): string {
  if (err instanceof ApiError) {
    const text = ERROR_TEXT[err.code];
    if (text) return text;
  }
  return errorMessage(err);
}
