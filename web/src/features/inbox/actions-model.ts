// The thread actions' pure parts (FD-26): the "…" menu, the snooze and pause presets, an operations item's payload as
// rows, the link confirm's words, and the start errors. Nothing here touches the DOM or the network, and every clock
// reading takes `now`.

import { PRACTICE_TIME_ZONE, type Channel, type ConversationStatus, type Identity, type IsoTime } from '@contracts';
import { serverNow } from '../../lib/clock';
import { practiceToday, shortDate } from '../../lib/format';

const TZ = PRACTICE_TIME_ZONE;
const HOUR = 3_600_000;

export type StartChannel = 'sms' | 'whatsapp' | 'email';

// ------------------------------------------------------------------------------------------------ the menu

export type MenuItemId =
  | 'assign_me'
  | 'assign_to'
  | 'unassign'
  | 'team'
  | 'labels'
  | 'priority'
  | 'snooze'
  | 'unsnooze'
  | 'pause_60'
  | 'pause_240'
  | 'assistant_off'
  | 'assistant_on'
  | 'resolve'
  | 'reopen';

export interface MenuState {
  kind: 'patient' | 'operations';
  status: ConversationStatus;
  assistant: 'on' | 'paused' | 'off';
  pendingDraft: boolean;
  assigneeId: number | null;
  meId: number;
}

/** `disabled` carries the reason, which the menu shows. */
export interface MenuItem {
  id: MenuItemId;
  label: string;
  disabled?: string;
}

/** Why Resolve waits: the server refuses it (409 pending_draft) while a draft awaits approval. */
export const RESOLVE_BLOCKED = 'Approve or discard the draft first.';

export const PAUSE_PRESETS: { label: string; minutes: number }[] = [
  { label: 'Pause 1 hour', minutes: 60 },
  { label: 'Pause 4 hours', minutes: 240 },
];

/**
 * What the "…" menu offers, in order: who has it, how it is sorted, snoozing, the assistant (patient conversations only)
 * and resolving. Only the switches that change the assistant: a pause while it runs, Turn on while it is paused or off.
 */
export function threadMenu(s: MenuState): MenuItem[] {
  const items: MenuItem[] = [];
  if (s.assigneeId !== s.meId) items.push({ id: 'assign_me', label: 'Assign to me' });
  items.push({ id: 'assign_to', label: 'Assign to…' });
  if (s.assigneeId !== null) items.push({ id: 'unassign', label: 'Unassign' });
  items.push({ id: 'team', label: 'Team' }, { id: 'labels', label: 'Labels' }, { id: 'priority', label: 'Priority' });
  if (s.status !== 'resolved') items.push({ id: 'snooze', label: 'Snooze' });
  if (s.status === 'snoozed') items.push({ id: 'unsnooze', label: 'Unsnooze' });
  if (s.kind === 'patient') {
    if (s.assistant === 'on') {
      items.push({ id: 'pause_60', label: PAUSE_PRESETS[0]!.label }, { id: 'pause_240', label: PAUSE_PRESETS[1]!.label });
    }
    if (s.assistant !== 'off') items.push({ id: 'assistant_off', label: 'Turn off' });
    if (s.assistant !== 'on') items.push({ id: 'assistant_on', label: 'Turn on' });
  }
  if (s.status === 'resolved') items.push({ id: 'reopen', label: 'Reopen' });
  else items.push(s.pendingDraft ? { id: 'resolve', label: 'Resolve', disabled: RESOLVE_BLOCKED } : { id: 'resolve', label: 'Resolve' });
  return items;
}

/** The labels to add and remove when the menu closes, as one change; null when the set is the same. */
export function labelChange(before: readonly string[], after: readonly string[]): { add?: string[]; remove?: string[] } | null {
  const add = after.filter((k) => !before.includes(k));
  const remove = before.filter((k) => !after.includes(k));
  if (add.length === 0 && remove.length === 0) return null;
  return { ...(add.length ? { add } : {}), ...(remove.length ? { remove } : {}) };
}

// ------------------------------------------------------------------------------------------------ practice time

const PARTS = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** The practice's wall clock at an instant, as if it were UTC. */
function wallMs(at: number): number {
  const p = Object.fromEntries(PARTS.formatToParts(new Date(at)).map((x) => [x.type, x.value]));
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
}

/** The instant a practice date ('2026-11-12') and time ('08:00') name; null for a date or time that does not exist. */
function practiceInstant(date: string, time: string): number | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const t = /^(\d{2}):(\d{2})$/.exec(time);
  if (!d || !t) return null;
  const [y, m, day, h, min] = [d[1], d[2], d[3], t[1], t[2]].map(Number) as [number, number, number, number, number];
  const wall = Date.UTC(y, m - 1, day, h, min);
  const check = new Date(wall);
  if (check.getUTCMonth() !== m - 1 || check.getUTCDate() !== day || h > 23 || min > 59) return null;
  // The zone's offset at that wall time, read twice so a change of offset in between is followed.
  let at = wall - (wallMs(wall) - wall);
  at = wall - (wallMs(at) - at);
  return at;
}

/** The practice's date a whole number of days after `date`. */
function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** 0 Sunday … 6 Saturday, of a calendar date. */
function weekday(date: string): number {
  return new Date(`${date}T12:00:00Z`).getUTCDay();
}

const iso = (ms: number): IsoTime => new Date(ms).toISOString();

/**
 * "In 1 hour"; "Tomorrow 8:00 AM" practice time, or "Monday 8:00 AM" when tomorrow is a Saturday or Sunday; and "Next
 * Monday 8:00 AM" (the first Monday after today), left out when it is the same time as the second.
 */
export function snoozePresets(now: Date = serverNow()): { label: string; until: IsoTime }[] {
  const today = practiceToday(now);
  const tomorrow = addDays(today, 1);
  const tomorrowDay = weekday(tomorrow);
  const weekend = tomorrowDay === 6 || tomorrowDay === 0;
  const second = weekend ? addDays(tomorrow, tomorrowDay === 6 ? 2 : 1) : tomorrow;
  const nextMonday = addDays(today, ((8 - weekday(today)) % 7) || 7);
  const at8 = (date: string) => iso(practiceInstant(date, '08:00') ?? 0);
  const presets = [
    { label: 'In 1 hour', until: iso(now.getTime() + HOUR) },
    { label: weekend ? 'Monday 8:00 AM' : 'Tomorrow 8:00 AM', until: at8(second) },
  ];
  if (nextMonday !== second) presets.push({ label: 'Next Monday 8:00 AM', until: at8(nextMonday) });
  return presets;
}

/** "Pick a time…": a practice date and time (the inputs' values) that must be in the future; null otherwise. */
export function snoozeFromPicker(date: string, time: string, now: Date = serverNow()): IsoTime | null {
  const at = practiceInstant(date, time);
  return at !== null && at > now.getTime() ? iso(at) : null;
}

// ------------------------------------------------------------------------------------------------ the record panel

/** 'due_date' → 'Due date', 'visitCount' → 'Visit count'. */
function humanise(key: string): string {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase();
  return words ? words[0]!.toUpperCase() + words.slice(1) : key;
}

type Scalar = string | number | boolean | null;
const isScalar = (v: unknown): v is Scalar => v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function scalarText(v: Scalar): string {
  if (v === null) return '—';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  return String(v);
}

/**
 * An operations item's payload as rows: keys humanised; strings, numbers and booleans as text; an array of scalars as a
 * list; one level of nested object as "Key: value" lines. Anything deeper, or a payload that is not an object, is null:
 * the panel shows the JSON instead.
 */
export function payloadRows(payload: unknown): { label: string; value: string | string[] }[] | null {
  if (payload === null || payload === undefined) return [];
  if (!isObject(payload)) return null;
  const rows: { label: string; value: string | string[] }[] = [];
  for (const [key, v] of Object.entries(payload)) {
    const label = humanise(key);
    if (isScalar(v)) rows.push({ label, value: scalarText(v) });
    else if (Array.isArray(v)) {
      if (!v.every(isScalar)) return null;
      rows.push({ label, value: v.map(scalarText) });
    } else if (isObject(v)) {
      const lines: string[] = [];
      for (const [k, inner] of Object.entries(v)) {
        if (!isScalar(inner)) return null;
        lines.push(`${humanise(k)}: ${scalarText(inner)}`);
      }
      rows.push({ label, value: lines });
    } else return null;
  }
  return rows;
}

/**
 * The inline confirm before a staff link (consultant Q1, FD-100 review M1). A staff link verifies only an SMS or WhatsApp
 * number on file for that patient alone; anywhere else the patient is linked unverified.
 */
export function linkConfirm(channel: Channel | null, p: { first_name: string; last_name: string; date_of_birth: string }): { question: string; detail: string; confirm: string; cancel: string } {
  const first = p.first_name;
  // A birth date always carries its year: the second argument is never in the same year.
  const born = shortDate(p.date_of_birth, '');
  const detail =
    channel === 'sms' || channel === 'whatsapp'
      ? `If this number is on file for ${first} alone, the assistant will answer it as ${first} and can see and change ${first}'s visits. If others share it, the assistant asks for a first name and date of birth first. If it isn't on file, only staff will.`
      : `Staff will see ${first}'s record here. The assistant won't treat this sender as ${first}.`;
  return { question: `Link to ${first} ${p.last_name}, born ${born}?`, detail, confirm: `Link to ${first}`, cancel: 'Cancel' };
}

/** The line under a linked patient's name. */
export function identityText(identity: Identity): string {
  return identity === 'verified' ? 'Verified' : "Not verified — the assistant won't discuss visits or records here";
}

/** The link search starts from a phone address's last seven digits; anything else starts empty. */
export function searchPrefill(channel: Channel | null, address: string | null): string {
  if (!address || (channel !== 'sms' && channel !== 'whatsapp' && channel !== 'voice')) return '';
  const digits = address.replace(/\D/g, '');
  return digits.length >= 7 ? digits.slice(-7) : '';
}

// ------------------------------------------------------------------------------------------------ starting

/** A refused start as a sentence; `other` is what errorMessage made of anything else (the code, spaced, by default). */
export function startErrorText(code: string, channel: StartChannel = 'sms', other: string = code.replace(/_/g, ' ')): string {
  if (code === 'no_address') return channel === 'email' ? 'No email on file.' : 'No mobile number on file.';
  if (code === 'channel_unavailable') return "WhatsApp isn't connected.";
  return other;
}
