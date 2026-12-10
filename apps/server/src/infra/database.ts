import { DatabaseSync } from 'node:sqlite';

interface Migration {
  version: number;
  up: string;
  down: string;
}

/** Applied in order. Never edit an applied migration; append a new one. */
const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    up: `
      CREATE TABLE users (
        id INTEGER PRIMARY KEY,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        password_hash TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE sessions (
        token_hash TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
      CREATE TABLE records (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        type TEXT NOT NULL,
        id TEXT NOT NULL,
        data TEXT NOT NULL,
        rev INTEGER NOT NULL,
        PRIMARY KEY (user_id, type, id)
      );
      CREATE INDEX records_user_rev ON records (user_id, rev);
      CREATE INDEX records_rev ON records (rev);
    `,
    down: `
      DROP INDEX records_rev;
      DROP INDEX records_user_rev;
      DROP TABLE records;
      DROP TABLE sessions;
      DROP TABLE users;
    `,
  },
  {
    version: 2,
    up: `
      CREATE TABLE api_tokens (
        id INTEGER PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        last_used_at TEXT
      );
      CREATE INDEX api_tokens_user ON api_tokens (user_id);
    `,
    down: `
      DROP INDEX api_tokens_user;
      DROP TABLE api_tokens;
    `,
  },
];

export function openDatabase(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  migrate(db, MIGRATIONS.length);
  return db;
}

/** Runs `fn` in an IMMEDIATE transaction; rolls back if it throws. */
export function transaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function currentVersion(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  return row.user_version;
}

/** Moves the schema up or down to `target` (0 = empty). */
export function migrate(db: DatabaseSync, target: number): void {
  let version = currentVersion(db);
  while (version < target) {
    const migration = MIGRATIONS[version]!;
    transaction(db, () => {
      db.exec(migration.up);
      db.exec(`PRAGMA user_version = ${migration.version}`);
    });
    version = migration.version;
  }
  while (version > target) {
    const migration = MIGRATIONS[version - 1]!;
    transaction(db, () => {
      db.exec(migration.down);
      db.exec(`PRAGMA user_version = ${migration.version - 1}`);
    });
    version = migration.version - 1;
  }
}
