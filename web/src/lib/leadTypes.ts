// The lead types (LD-22): the three built-ins plus any the admin added. Loaded once after sign-in and again
// whenever the admin changes one; until then the built-in names are shown, so the first paint is right.
import type { Category, LeadType } from '@contracts';
import { useSyncExternalStore } from 'react';
import { api } from './api';
import type { Tone } from './format';

export const BUILT_IN_TYPES: LeadType[] = [
  { category: 'offplan', label: 'Off-plan', active: true, built_in: true },
  { category: 'secondary', label: 'Secondary', active: true, built_in: true },
  { category: 'rental', label: 'Rental', active: true, built_in: true },
];

let types: LeadType[] = BUILT_IN_TYPES;
const listeners = new Set<() => void>();

export function setLeadTypes(next: LeadType[]): void {
  types = next;
  for (const l of listeners) l();
}

export async function loadLeadTypes(): Promise<void> {
  try {
    setLeadTypes(await api('GET /api/categories'));
  } catch {
    // Keep what is shown; a lead of an added type reads as its key until the next load.
  }
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useLeadTypes(): LeadType[] {
  return useSyncExternalStore(subscribe, () => types);
}

/** The type's name; its key if the list does not know it yet. */
export function typeLabel(list: LeadType[], c: Category | null | undefined): string {
  if (!c) return 'Unknown';
  return list.find((t) => t.category === c)?.label ?? c;
}

const BUILT_IN_TONES: Record<string, Tone> = { offplan: 'gold', secondary: 'navy', rental: 'teal' };

/** Built-ins keep their colours; every added type shares plum, so none borrows a status colour. */
export function typeTone(c: Category | null | undefined): Tone {
  if (!c) return 'muted';
  return BUILT_IN_TONES[c] ?? 'plum';
}

/** Avatar tint class suffix: the built-in key, "other" for an added type, "none" when unknown. */
export function typeTint(c: Category | null): string {
  if (!c) return 'none';
  return c in BUILT_IN_TONES ? c : 'other';
}

/** Types offered for a new choice (filters, agent form, playground): active ones, plus any already chosen. */
export function choosable(list: LeadType[], chosen: readonly string[] = []): LeadType[] {
  return list.filter((t) => t.active || chosen.includes(t.category));
}
