import type Database from 'better-sqlite3';

export type Db = Database.Database;

export function nowIso(): string {
  return new Date().toISOString();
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
