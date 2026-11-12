import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { tmpDb, type TmpDb } from '../../test/helpers.js';
import { checkSettings } from './store.js';
import { SettingsError } from './templates.js';
import type { PatternEngine } from './types.js';

let tmp: TmpDb | undefined;
afterEach(() => {
  tmp?.cleanup();
  tmp = undefined;
});

// `a` is accepted by the loose schema only.
const LOOSE = z.strictObject({ team_key: z.string(), a: z.number().default(1) });
const ONLY_B = z.strictObject({ team_key: z.string(), b: z.number() });

/** An engine with a schema for the key `keyed` only, and a refinement that names a code the way FD-51's engines do. */
function engine(): PatternEngine<{ team_key: string }> {
  return {
    pattern: 'exception',
    settings: LOOSE,
    settingsFor: (key) => (key === 'keyed' ? ONLY_B.refine((s) => s.team_key === 'known', { path: ['team_key'], message: 'unknown_team' }) : null),
    tick: async () => {},
    live: () => ({ pattern: 'exception', exception: {} as never }),
  };
}

const refused = (fn: () => unknown): SettingsError['issues'] | null => {
  try {
    fn();
    return null;
  } catch (err) {
    if (err instanceof SettingsError) return err.issues;
    throw err;
  }
};

describe('checkSettings by workflow key', () => {
  it('parses with the engine\'s schema for that key, and names a code the engine\'s refinement gives', () => {
    tmp = tmpDb();
    const opts = { engines: [engine()] };
    expect(refused(() => checkSettings(tmp?.db as never, 'exception', { team_key: 'known', b: 2 }, { ...opts, key: 'keyed' }))).toBeNull();
    expect(checkSettings(tmp.db, 'exception', { team_key: 'known', b: 2 }, { ...opts, key: 'keyed' })).toEqual({ team_key: 'known', b: 2 });
    // The loose schema would take `a`; the keyed one does not.
    expect(refused(() => checkSettings(tmp?.db as never, 'exception', { team_key: 'known', a: 2 }, { ...opts, key: 'keyed' }))?.map((i) => i.path).sort()).toEqual(['b', 'settings']);
    expect(refused(() => checkSettings(tmp?.db as never, 'exception', { team_key: 'nobody', b: 2 }, { ...opts, key: 'keyed' }))).toEqual([{ path: 'team_key', code: 'unknown_team' }]);
  });

  it('refuses a key the engine has no schema for, and uses `settings` without a key', () => {
    tmp = tmpDb();
    const opts = { engines: [engine()] };
    expect(refused(() => checkSettings(tmp?.db as never, 'exception', { team_key: 'known' }, { ...opts, key: 'other' }))).toEqual([{ path: 'settings', code: 'invalid' }]);
    // Without a key: the engine's own `settings`, with its default.
    expect(checkSettings(tmp.db, 'exception', { team_key: 'known' }, opts)).toEqual({ team_key: 'known', a: 1 });
  });

  it('an engine with no settingsFor is parsed by `settings` whatever the key', () => {
    tmp = tmpDb();
    const plain: PatternEngine<{ team_key: string }> = { ...engine(), settingsFor: undefined as never };
    delete (plain as { settingsFor?: unknown }).settingsFor;
    expect(checkSettings(tmp.db, 'exception', { team_key: 'x' }, { engines: [plain], key: 'anything' })).toEqual({ team_key: 'x', a: 1 });
  });
});
