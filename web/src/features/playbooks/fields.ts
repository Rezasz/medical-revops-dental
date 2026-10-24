import type { PlaybookField } from '@contracts';

/** Editor row: a playbook field plus whether the key was set by hand (stops auto-derivation). */
export interface FieldRow extends PlaybookField {
  keyTouched: boolean;
}

export type FieldsAction =
  | { type: 'reset'; rows: FieldRow[] }
  | { type: 'add' }
  | { type: 'remove'; index: number }
  | { type: 'rename'; index: number; label: string }
  | { type: 'setKey'; index: number; key: string }
  | { type: 'toggleRequired'; index: number };

/** "Move-in date!" -> "move_in_date". Empty when the label has no latin letters or digits. */
export function snakeCase(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/** Saved fields keep their key on rename (leads.collected already uses it). */
export const rowsFromFields = (fields: PlaybookField[]): FieldRow[] => fields.map((f) => ({ ...f, keyTouched: true }));

export const rowsToFields = (rows: FieldRow[]): PlaybookField[] =>
  rows.map((r) => ({ key: r.key.trim(), label: r.label.trim(), required: r.required }));

export function fieldsReducer(rows: FieldRow[], action: FieldsAction): FieldRow[] {
  switch (action.type) {
    case 'reset':
      return action.rows;
    case 'add':
      return [...rows, { label: '', key: '', required: false, keyTouched: false }];
    case 'remove':
      return rows.filter((_, i) => i !== action.index);
    case 'rename':
      return rows.map((r, i) =>
        i !== action.index ? r : { ...r, label: action.label, key: r.keyTouched ? r.key : snakeCase(action.label) },
      );
    case 'setKey':
      return rows.map((r, i) => (i === action.index ? { ...r, key: action.key, keyTouched: true } : r));
    case 'toggleRequired':
      return rows.map((r, i) => (i === action.index ? { ...r, required: !r.required } : r));
  }
}

/** Keys used by more than one row (empty keys are reported separately). */
export function duplicateKeys(rows: FieldRow[]): Set<string> {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const r of rows) {
    const k = r.key.trim();
    if (!k) continue;
    if (seen.has(k)) dup.add(k);
    seen.add(k);
  }
  return dup;
}
