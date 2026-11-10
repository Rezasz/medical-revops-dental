import type { WaInbound } from '../contracts.js';
import { normalisePhone } from '../lib/phone.js';

/** The part after `@`, e.g. `s.whatsapp.net`, `lid`, `g.us`. Safe to log: it carries no identity. */
export function jidServer(jid: string | null | undefined): string {
  const at = jid?.lastIndexOf('@') ?? -1;
  return jid && at >= 0 ? jid.slice(at + 1) : 'unknown';
}

export function chatKindOf(jid: string | null | undefined): WaInbound['chat_kind'] {
  if (!jid) return 'other';
  const server = jidServer(jid);
  const user = jid.slice(0, jid.lastIndexOf('@'));
  switch (server) {
    case 's.whatsapp.net':
    case 'c.us':
    case 'lid':
    case 'hosted':
    case 'hosted.lid':
      return 'user';
    case 'g.us':
      return 'group';
    case 'broadcast':
      return user === 'status' ? 'status' : 'broadcast';
    case 'newsletter':
      return 'newsletter';
    default:
      return 'other';
  }
}

/** E.164 from a phone-number jid (`971501234567:12@s.whatsapp.net`); null for LIDs and anything else. */
export function phoneFromPnJid(jid: string | null | undefined): string | null {
  if (!jid) return null;
  const server = jidServer(jid);
  if (server !== 's.whatsapp.net' && server !== 'c.us' && server !== 'hosted') return null;
  const user = jid.slice(0, jid.lastIndexOf('@')).split(':')[0] ?? '';
  // A jid's user part is an international number without its plus sign: ten digits are not a US number here.
  return /^\d{7,15}$/.test(user) ? normalisePhone(`+${user}`) : null;
}
