import type { Macro } from '@contracts';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../../lib/api';
import { filterMacros, macroApplyError, withReply } from './macro-model';

const macro = (id: number, title: string, body = ''): Macro => ({ id, title, body, actions: [], position: id });

describe('the macro reply goes into the composer', () => {
  it('fills an empty composer, and one that holds only white space', () => {
    expect(withReply('', 'Hi Lena.')).toBe('Hi Lena.');
    expect(withReply('  \n ', 'Hi Lena.')).toBe('Hi Lena.');
  });

  it('goes after a blank line when there is text already, whatever line ends it has', () => {
    expect(withReply('Thanks for waiting.', 'Hi Lena.')).toBe('Thanks for waiting.\n\nHi Lena.');
    expect(withReply('Thanks for waiting.\n', 'Hi Lena.')).toBe('Thanks for waiting.\n\nHi Lena.');
    expect(withReply('Thanks for waiting.\n\n\n', 'Hi Lena.')).toBe('Thanks for waiting.\n\nHi Lena.');
  });
});

describe('the macro menu search', () => {
  const list = [macro(1, 'Balance reply', 'Your balance is ready.'), macro(2, 'Recall due', 'Time for your cleaning.'), macro(3, 'Close out')];

  it('finds a macro by its title or its reply, ignoring case, and keeps the admin order', () => {
    expect(filterMacros(list, '').map((m) => m.id)).toEqual([1, 2, 3]);
    expect(filterMacros(list, '  ').map((m) => m.id)).toEqual([1, 2, 3]);
    expect(filterMacros(list, 'BALANCE').map((m) => m.id)).toEqual([1]);
    expect(filterMacros(list, 'cleaning').map((m) => m.id)).toEqual([2]);
    expect(filterMacros(list, 'e').map((m) => m.id)).toEqual([1, 2, 3]);
    expect(filterMacros(list, 'zzz')).toEqual([]);
  });
});

describe('the words for an apply that was refused', () => {
  it('names a stale macro and a waiting draft, and leaves other errors as the page says them', () => {
    expect(macroApplyError(new ApiError(409, 'macro_stale'))).toBe('A label or team in this macro no longer exists — ask an admin to fix it.');
    expect(macroApplyError(new ApiError(409, 'pending_draft'))).toBe('Approve or discard the draft first.');
    expect(macroApplyError(new ApiError(404, 'not_found'))).toBe('not found');
    expect(macroApplyError(new ApiError(403, 'forbidden'))).toBe('forbidden');
    expect(macroApplyError(new Error('network down'))).toBe('network down');
  });
});
