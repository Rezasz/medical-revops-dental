import { describe, expect, it } from 'vitest';
import { hasDraft, type FieldState } from './update';

const field = (over: Partial<FieldState> = {}): FieldState => ({ tag: 'textarea', type: '', value: '', focused: false, ...over });

describe('hasDraft: a reload into a new version waits while the user is typing', () => {
  it('no fields, or only empty unfocused ones: safe to reload', () => {
    expect(hasDraft([])).toBe(false);
    expect(hasDraft([field(), field({ tag: 'input', type: 'text' }), field({ tag: 'input', type: 'search' })])).toBe(false);
  });

  it('unsent text in a message box or any text field: wait', () => {
    expect(hasDraft([field({ value: 'Hi Omar, I can' })])).toBe(true);
    expect(hasDraft([field({ tag: 'input', type: 'text', value: '+97150' })])).toBe(true);
    expect(hasDraft([field({ tag: 'input', type: 'password', value: 'x' })])).toBe(true);
  });

  it('a focused text field, even empty: wait (the keyboard is up)', () => {
    expect(hasDraft([field({ focused: true })])).toBe(true);
    expect(hasDraft([field({ tag: 'input', type: 'text', focused: true })])).toBe(true);
  });

  it('whitespace only is not a draft; checkboxes, buttons and hidden inputs never count', () => {
    expect(hasDraft([field({ value: '  \n ' })])).toBe(false);
    for (const type of ['checkbox', 'radio', 'hidden', 'button', 'submit', 'file', 'range']) {
      expect(hasDraft([field({ tag: 'input', type, value: 'on', focused: true })]), type).toBe(false);
    }
  });

  it('a select is not typing', () => {
    expect(hasDraft([field({ tag: 'select', value: 'rental', focused: true })])).toBe(false);
  });
});
