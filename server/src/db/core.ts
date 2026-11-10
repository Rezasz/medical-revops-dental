import type Database from 'better-sqlite3';
import { nowIso as clockNowIso } from '../lib/clock.js';

export type Db = Database.Database;

/** Practice time as an ISO string: delegates to the clock, so the demo offset applies to every stamp. */
export function nowIso(): string {
  return clockNowIso();
}

/**
 * Runs fn in one transaction (nested calls become savepoints). better-sqlite3 is synchronous:
 * never await inside fn — do network work before or after.
 */
export function tx<T>(db: Db, fn: (db: Db) => T): T {
  return db.transaction(() => fn(db))();
}

export function parseJson<T>(text: string | null | undefined, fallback: T): T {
  if (text == null || text === '') return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}
