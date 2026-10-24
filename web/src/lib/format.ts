import { CATEGORY_LABELS, VOICE_NOTE_TAG, type Category, type LeadSource, type LeadStatus } from '@contracts';

const TZ = 'Asia/Dubai';

export const STATUS_LABELS: Record<LeadStatus, string> = {
  new: 'New',
  chatting: 'Chatting',
  qualified: 'Qualified',
  needs_agent: 'Needs agent',
  handed_over: 'Handed over',
  contacted: 'Contacted',
  viewing: 'Viewing',
  won: 'Won',
  lost: 'Lost',
  personal: 'Personal',
};

export type Tone = 'navy' | 'gold' | 'teal' | 'green' | 'orange' | 'red' | 'muted';

export const STATUS_TONES: Record<LeadStatus, Tone> = {
  new: 'muted',
  chatting: 'navy',
  qualified: 'gold',
  needs_agent: 'orange',
  handed_over: 'navy',
  contacted: 'teal',
  viewing: 'teal',
  won: 'green',
  lost: 'muted',
  personal: 'muted',
};

export const CATEGORY_TONES: Record<Category, Tone> = { offplan: 'gold', secondary: 'navy', rental: 'teal' };

export const SOURCE_LABELS: Record<LeadSource, string> = {
  bayut: 'Bayut',
  propertyfinder: 'Property Finder',
  whatsapp: 'WhatsApp',
};

export function categoryLabel(c: Category | null | undefined): string {
  return c ? CATEGORY_LABELS[c] : 'Unknown';
}

export function initials(name: string | null | undefined): string {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? (parts.at(-1)?.[0] ?? '') : '')).toUpperCase();
}

/** "14:05" today, "Mon 14:05" this week, else "12 Oct" — in Dubai time. */
export function shortTime(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return '';
  const d = new Date(iso);
  const day = (x: Date) => x.toLocaleDateString('en-CA', { timeZone: TZ });
  const time = d.toLocaleTimeString('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
  if (day(d) === day(now)) return time;
  if (now.getTime() - d.getTime() < 6 * 86_400_000) {
    return `${d.toLocaleDateString('en-GB', { timeZone: TZ, weekday: 'short' })} ${time}`;
  }
  return d.toLocaleDateString('en-GB', { timeZone: TZ, day: 'numeric', month: 'short' });
}

/** Full Dubai date and time, e.g. "24 Oct 2026, 17:21". */
export function fullTime(iso: string | null | undefined): string {
  if (!iso) return '';
  return new Date(iso).toLocaleString('en-GB', {
    timeZone: TZ,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** 95 → "1m 35s", 7200 → "2h", 90000 → "1d 1h". */
export function duration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return '–';
  const s = Math.round(seconds);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m${s % 60 ? ` ${s % 60}s` : ''}`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h${Math.floor((s % 3600) / 60) ? ` ${Math.floor((s % 3600) / 60)}m` : ''}`;
  return `${Math.floor(s / 86_400)}d${Math.floor((s % 86_400) / 3600) ? ` ${Math.floor((s % 86_400) / 3600)}h` : ''}`;
}

export function percent(ratio: number | null | undefined): string {
  if (ratio == null || !Number.isFinite(ratio)) return '–';
  return `${Math.round(ratio * 100)}%`;
}

/** Today's date in Dubai as YYYY-MM-DD. */
export function dubaiToday(now: Date = new Date()): string {
  return now.toLocaleDateString('en-CA', { timeZone: TZ });
}

/** A stored voice note is "[voice note]" or "[voice note] <transcript>" (server/src/wa/inbound.ts). */
export function voiceNote(text: string): { transcript: string | null } | null {
  if (text !== VOICE_NOTE_TAG && !text.startsWith(`${VOICE_NOTE_TAG} `)) return null;
  const transcript = text.slice(VOICE_NOTE_TAG.length).trim();
  return { transcript: transcript || null };
}
