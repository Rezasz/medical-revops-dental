import { describe, expect, it } from 'vitest';
import { duplicateKeys, fieldsReducer, rowsFromFields, rowsToFields, snakeCase, type FieldRow } from './fields';

const base: FieldRow[] = rowsFromFields([
  { key: 'budget', label: 'Budget', required: true },
  { key: 'area', label: 'Area', required: false },
]);

describe('snakeCase', () => {
  it('lowercases and joins words', () => {
    expect(snakeCase('Move-in date!')).toBe('move_in_date');
    expect(snakeCase('  Number of  Bedrooms ')).toBe('number_of_bedrooms');
  });
  it('gives empty for labels without latin letters or digits', () => {
    expect(snakeCase('ميزانية')).toBe('');
  });
});

describe('fieldsReducer', () => {
  it('adds an empty optional row', () => {
    const next = fieldsReducer(base, { type: 'add' });
    expect(next).toHaveLength(3);
    expect(next[2]).toMatchObject({ label: '', key: '', required: false });
  });

  it('removes a row by index', () => {
    expect(fieldsReducer(base, { type: 'remove', index: 0 }).map((r) => r.key)).toEqual(['area']);
  });

  it('renaming a new row derives the key from the label', () => {
    let rows = fieldsReducer(base, { type: 'add' });
    rows = fieldsReducer(rows, { type: 'rename', index: 2, label: 'Move-in date' });
    expect(rows[2]?.key).toBe('move_in_date');
  });

  it('renaming a saved row keeps its key', () => {
    const rows = fieldsReducer(base, { type: 'rename', index: 0, label: 'Max budget' });
    expect(rows[0]).toMatchObject({ label: 'Max budget', key: 'budget' });
  });

  it('stops deriving once the key was edited by hand', () => {
    let rows = fieldsReducer(base, { type: 'add' });
    rows = fieldsReducer(rows, { type: 'setKey', index: 2, key: 'when' });
    rows = fieldsReducer(rows, { type: 'rename', index: 2, label: 'Move-in date' });
    expect(rows[2]?.key).toBe('when');
  });

  it('toggles required', () => {
    const rows = fieldsReducer(base, { type: 'toggleRequired', index: 1 });
    expect(rows.map((r) => r.required)).toEqual([true, true]);
  });

  it('does not mutate the previous state', () => {
    const copy = JSON.parse(JSON.stringify(base));
    fieldsReducer(base, { type: 'toggleRequired', index: 0 });
    expect(base).toEqual(copy);
  });

  it('reset replaces the rows', () => {
    expect(fieldsReducer(base, { type: 'reset', rows: [] })).toEqual([]);
  });
});

describe('duplicateKeys', () => {
  it('flags every key that is shared', () => {
    const rows = fieldsReducer(fieldsReducer(base, { type: 'add' }), { type: 'setKey', index: 2, key: 'budget' });
    expect([...duplicateKeys(rows)]).toEqual(['budget']);
  });
  it('ignores empty and unique keys', () => {
    expect(duplicateKeys(base).size).toBe(0);
    expect(duplicateKeys(fieldsReducer(base, { type: 'add' })).size).toBe(0);
  });
});

describe('rowsToFields', () => {
  it('drops the editor flag and trims', () => {
    expect(rowsToFields([{ label: ' Budget ', key: 'budget', required: true, keyTouched: true }])).toEqual([
      { label: 'Budget', key: 'budget', required: true },
    ]);
  });
});
