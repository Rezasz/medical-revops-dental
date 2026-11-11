// The macro menu's pure parts: where a macro's reply goes in the composer, the search, and the words for a refused apply.

import type { Macro } from '@contracts';
import { ApiError, errorMessage } from '../../lib/api';

/** The reply goes into an empty composer as it is, or after a blank line below what is already written. */
export function withReply(existing: string, reply: string): string {
  return existing.trim() === '' ? reply : `${existing.replace(/\s+$/, '')}\n\n${reply}`;
}

/** Macros whose title or reply holds the search, ignoring case, in the admin's order; every macro for an empty search. */
export function filterMacros(macros: Macro[], query: string): Macro[] {
  const q = query.trim().toLowerCase();
  if (q === '') return macros;
  return macros.filter((m) => m.title.toLowerCase().includes(q) || m.body.toLowerCase().includes(q));
}

/** The words for the two refusals an apply can give; any other error reads as the page says errors. */
export function macroApplyError(err: unknown): string {
  if (err instanceof ApiError && err.status === 409 && err.code === 'macro_stale') return 'A label or team in this macro no longer exists — ask an admin to fix it.';
  if (err instanceof ApiError && err.status === 409 && err.code === 'pending_draft') return 'Approve or discard the draft first.';
  return errorMessage(err);
}
