import { describe, expect, it } from 'vitest';
import { argsTemplate, parseArgs, prettyResult, schemaParams } from './args';

const schema = {
  type: 'object',
  properties: {
    area: { type: 'string', description: 'Community name' },
    max_price: { type: 'number' },
    bedrooms: { type: 'integer' },
    furnished: { type: 'boolean' },
    amenities: { type: 'array', items: { type: 'string' } },
    purpose: { type: 'string', enum: ['sale', 'rent'] },
  },
  required: ['area', 'bedrooms', 'furnished', 'amenities', 'purpose'],
};

describe('argsTemplate', () => {
  it('prefills only the required fields, typed, and the first enum value', () => {
    expect(JSON.parse(argsTemplate(schema))).toEqual({ area: '', bedrooms: 0, furnished: false, amenities: [], purpose: 'sale' });
  });

  it('gives {} for a tool without parameters or a malformed schema', () => {
    expect(argsTemplate({ type: 'object', properties: {} })).toBe('{}');
    expect(argsTemplate({})).toBe('{}');
    expect(argsTemplate({ type: 'object', properties: { a: { type: 'string' } }, required: 'a' })).toBe('{}');
  });
});

describe('schemaParams', () => {
  it('lists every parameter with its type, required flag and description', () => {
    expect(schemaParams(schema).slice(0, 2)).toEqual([
      { name: 'area', type: 'string', required: true, description: 'Community name' },
      { name: 'max_price', type: 'number', required: false, description: '' },
    ]);
    expect(schemaParams(schema).find((p) => p.name === 'purpose')?.type).toBe('sale | rent');
    expect(schemaParams({})).toEqual([]);
  });
});

describe('parseArgs', () => {
  it('accepts a JSON object, and blank as {}', () => {
    expect(parseArgs('{"area":"Marina"}')).toEqual({ ok: true, value: { area: 'Marina' } });
    expect(parseArgs('  ')).toEqual({ ok: true, value: {} });
  });

  it('rejects broken JSON and anything that is not an object', () => {
    for (const text of ['{area:', '[1]', '"x"', '3', 'null']) {
      expect(parseArgs(text).ok, text).toBe(false);
    }
  });
});

describe('prettyResult', () => {
  it('indents JSON results and leaves plain text alone', () => {
    expect(prettyResult('{"a":1}')).toBe('{\n  "a": 1\n}');
    expect(prettyResult('3 listings found')).toBe('3 listings found');
  });
});
