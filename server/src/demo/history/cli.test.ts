import { describe, expect, it } from 'vitest';
import { parseHistoryArgs } from './cli.js';

// The CLI's arguments (FD-78, PM consult 53): `--days N` (28 to 91, default 91) and `--seed N` (a whole number from 0 to
// 4294967295, default the env's), each as `--flag N` or `--flag=N`. Everything else is refused, so a typo never runs a
// 91-day history by accident. The bounds are written here as literals.

describe('the history CLI', () => {
  it('the CLI reads --days and --seed, and refuses anything else', () => {
    // Defaults: the plan's 91 days, and no seed of its own (the env's seed is used)
    expect(parseHistoryArgs([])).toEqual({ ok: true, days: 91, seed: null });
    expect(parseHistoryArgs(['--days', '28'])).toEqual({ ok: true, days: 28, seed: null });
    expect(parseHistoryArgs(['--days=60', '--seed=42'])).toEqual({ ok: true, days: 60, seed: 42 });
    expect(parseHistoryArgs(['--seed', '0', '--days', '91'])).toEqual({ ok: true, days: 91, seed: 0 });
    expect(parseHistoryArgs(['--seed', '4294967295'])).toEqual({ ok: true, days: 91, seed: 4_294_967_295 });

    const refused = (argv: string[]): string => {
      const r = parseHistoryArgs(argv);
      expect(r.ok, argv.join(' ')).toBe(false);
      return r.ok ? '' : r.error;
    };
    // Out of range, not whole, not a number, or no value
    for (const days of ['27', '92', '0', '-1', '60.5', '6e1', '0x3c', 'sixty', '', ' 60']) refused(['--days', days]);
    for (const seed of ['-1', '4294967296', '1.5', '1e3', 'abc', '']) refused(['--seed', seed]);
    refused(['--days']);
    refused(['--seed']);
    refused(['--days', '--seed', '5']);
    refused(['--days=']);
    // Unknown flags, a short flag, a bare word, a repeated flag, a flag with a value glued on
    refused(['--help']);
    refused(['--day', '60']);
    refused(['-d', '60']);
    refused(['60']);
    refused(['--days', '60', 'extra']);
    refused(['--days', '60', '--days', '61']);
    refused(['--seed=1', '--seed=2']);
    refused(['--days60']);
    refused(['--force']);
    // The refusal names the flag and states the rule
    expect(refused(['--days', '27'])).toContain('--days');
    expect(refused(['--days', '27'])).toContain('28');
    expect(refused(['--bogus'])).toContain('--bogus');
  });
});
