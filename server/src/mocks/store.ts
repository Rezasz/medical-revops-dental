import Database from 'better-sqlite3';
import { nowIso } from '../lib/clock.js';

/** One entry of the change log. `at` is practice time (the clock module), so a demo jump moves it. */
export interface MockChange {
  seq: number;
  kind: string;
  id: string;
  op: 'create' | 'update' | 'delete';
  at: string;
}

export interface MocksStore {
  get<T>(kind: string, id: string): T | null;
  /** Ordered by id. */
  list<T>(kind: string): T[];
  /** Create or update; appends to the change log. */
  put<T>(kind: string, id: string, doc: T): void;
  /** Appends a delete; removing a document that is not there logs nothing. */
  remove(kind: string, id: string): void;
  /** Changes after `seq`, oldest first. `kinds` undefined means every kind; an empty list means none. */
  changesSince(seq: number, kinds?: readonly string[]): MockChange[];
  /** Commits when `fn` returns, rolls back everything (documents, log, sequence) when it throws. Nests. */
  transaction<T>(fn: () => T): T;
  /** Clears documents and the change log. Sequence numbers keep rising, so an old cursor never skips new changes. */
  reset(): void;
  close(): void;
}

// The mocks' file is disposable: reset reseeds it, so the store creates its own schema and has no migrations.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS docs (
  kind TEXT NOT NULL,
  id   TEXT NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY (kind, id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS changes (
  seq  INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  id   TEXT NOT NULL,
  op   TEXT NOT NULL CHECK (op IN ('create', 'update', 'delete')),
  at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS changes_kind ON changes (kind, seq);
`;

/** `:memory:` is allowed. */
export function openMocksStore(file: string): MocksStore {
  const db = new Database(file);
  if (file !== ':memory:') db.pragma('journal_mode = WAL');
  db.exec(SCHEMA);

  const getBody = db.prepare<[string, string], { body: string }>('SELECT body FROM docs WHERE kind = ? AND id = ?');
  const listBodies = db.prepare<[string], { body: string }>('SELECT body FROM docs WHERE kind = ? ORDER BY id');
  const upsert = db.prepare<[string, string, string]>(
    'INSERT INTO docs (kind, id, body) VALUES (?, ?, ?) ON CONFLICT (kind, id) DO UPDATE SET body = excluded.body',
  );
  const del = db.prepare<[string, string]>('DELETE FROM docs WHERE kind = ? AND id = ?');
  const log = db.prepare<[string, string, string, string]>('INSERT INTO changes (kind, id, op, at) VALUES (?, ?, ?, ?)');
  const since = db.prepare<[number], MockChange>('SELECT seq, kind, id, op, at FROM changes WHERE seq > ? ORDER BY seq');

  const put = db.transaction((kind: string, id: string, body: string) => {
    const existed = getBody.get(kind, id) !== undefined;
    upsert.run(kind, id, body);
    log.run(kind, id, existed ? 'update' : 'create', nowIso());
  });
  const remove = db.transaction((kind: string, id: string) => {
    if (del.run(kind, id).changes > 0) log.run(kind, id, 'delete', nowIso());
  });

  return {
    get<T>(kind: string, id: string): T | null {
      const row = getBody.get(kind, id);
      return row ? (JSON.parse(row.body) as T) : null;
    },
    list<T>(kind: string): T[] {
      return listBodies.all(kind).map((r) => JSON.parse(r.body) as T);
    },
    put(kind, id, doc) {
      put(kind, id, JSON.stringify(doc));
    },
    remove(kind, id) {
      remove(kind, id);
    },
    changesSince(seq, kinds) {
      if (!kinds) return since.all(seq);
      if (kinds.length === 0) return [];
      const marks = kinds.map(() => '?').join(', ');
      return db
        .prepare<unknown[], MockChange>(`SELECT seq, kind, id, op, at FROM changes WHERE seq > ? AND kind IN (${marks}) ORDER BY seq`)
        .all(seq, ...kinds);
    },
    transaction<T>(fn: () => T): T {
      return db.transaction(fn)();
    },
    reset() {
      // DELETE, not DROP: the AUTOINCREMENT counter in sqlite_sequence stays.
      db.transaction(() => {
        db.exec('DELETE FROM docs; DELETE FROM changes;');
      })();
    },
    close() {
      db.close();
    },
  };
}
