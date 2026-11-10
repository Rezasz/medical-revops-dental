import { PRACTICE_TIME_ZONE, VOICE_NOTE_TAG, type Channel, type LeadSource, type LeadStatus } from '@contracts';

const TZ = PRACTICE_TIME_ZONE;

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

export type Tone = 'navy' | 'gold' | 'teal' | 'green' | 'orange' | 'red' | 'plum' | 'muted';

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

export const SOURCE_LABELS: Record<LeadSource, string> = {
  bayut: 'Bayut',
  propertyfinder: 'Property Finder',
  whatsapp: 'WhatsApp',
};

/** A conversation's channel in words (the patient page, the inbox). `voice` is a phone call. */
export const CHANNEL_LABELS: Record<Channel, string> = {
  sms: 'SMS',
  whatsapp: 'WhatsApp',
  email: 'Email',
  webchat: 'Web chat',
  voice: 'Call',
  social: 'Social',
  form: 'Form',
};

export function initials(name: string | null | undefined): string {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? (parts.at(-1)?.[0] ?? '') : '')).toUpperCase();
}

/** "14:05" today, "Mon 14:05" this week, else "12 Oct" — in practice time. */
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

/** Full practice date and time, e.g. "24 Oct 2026, 17:21". */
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

/** Today's date in the practice's time zone as YYYY-MM-DD. */
export function practiceToday(now: Date = new Date()): string {
  return now.toLocaleDateString('en-CA', { timeZone: TZ });
}

/** A stored voice note is "[voice note]" or "[voice note] <transcript>" (server/src/wa/inbound.ts). */
export function voiceNote(text: string): { transcript: string | null } | null {
  if (text !== VOICE_NOTE_TAG && !text.startsWith(`${VOICE_NOTE_TAG} `)) return null;
  const transcript = text.slice(VOICE_NOTE_TAG.length).trim();
  return { transcript: transcript || null };
}

/** '+14805550182' → '(480) 555-0182'; a number outside the US or Canada is left as given; null → ''. */
export function formatPhone(e164: string | null | undefined): string {
  if (!e164) return '';
  const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e164);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : e164;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** '2026-11-12' → 'Nov 12'; a date outside the current year (`today`'s) adds it: 'Apr 18, 2025'. Plain strings, no zone. */
export function shortDate(d: string, today: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  if (!m) return d;
  const text = `${MONTHS[Number(m[2]) - 1] ?? m[2]} ${Number(m[3])}`;
  return m[1] === today.slice(0, 4) ? text : `${text}, ${m[1]}`;
}

const USD = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

/** 184000 → '$1,840.00'. */
export function money(cents: number): string {
  return USD.format(cents / 100);
}
