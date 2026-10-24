import { normalisePhone } from './phone.js';

/** The listing agent as a portal reports it (spec §7): id plus email/phone when present. */
export interface PortalAgentRef {
  id: string | null;
  email: string | null;
  /** E.164 */
  phone: string | null;
}

/**
 * Stored in leads.portal_agent_ref as "id=…;email=…;phone=…" (only present parts).
 * LD-8 writes it, LD-9 matches agents against it.
 */
export function formatPortalAgentRef(ref: Partial<PortalAgentRef>): string | null {
  const parts: string[] = [];
  const id = ref.id?.trim();
  const email = ref.email?.trim().toLowerCase();
  const phone = normalisePhone(ref.phone ?? null);
  if (id) parts.push(`id=${id.replace(/[;=]/g, '')}`);
  if (email) parts.push(`email=${email.replace(/[;=]/g, '')}`);
  if (phone) parts.push(`phone=${phone}`);
  return parts.length ? parts.join(';') : null;
}

export function parsePortalAgentRef(value: string | null | undefined): PortalAgentRef {
  const ref: PortalAgentRef = { id: null, email: null, phone: null };
  for (const part of (value ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq < 1) continue;
    const key = part.slice(0, eq);
    const val = part.slice(eq + 1);
    if (!val) continue;
    if (key === 'id') ref.id = val;
    else if (key === 'email') ref.email = val.toLowerCase();
    else if (key === 'phone') ref.phone = normalisePhone(val);
  }
  return ref;
}
