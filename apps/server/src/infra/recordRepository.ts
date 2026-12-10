import type { DatabaseSync } from 'node:sqlite';
import type { AnyEntity, RecordType, SyncChange } from '@mountdone/shared';

export interface StoredChange {
  change: SyncChange;
  rev: number;
}

/** Per-user record store. `rev` is a server-wide counter that orders changes for incremental pulls. */
export class RecordRepository {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  find(userId: number, type: RecordType, id: string): AnyEntity | undefined {
    const row = this.db
      .prepare('SELECT data FROM records WHERE user_id = ? AND type = ? AND id = ?')
      .get(userId, type, id) as { data: string } | undefined;
    return row === undefined ? undefined : (JSON.parse(row.data) as AnyEntity);
  }

  /** Must run inside a transaction so the revision is unique. */
  upsert(userId: number, change: SyncChange): void {
    const { rev } = this.db
      .prepare('SELECT COALESCE(MAX(rev), 0) + 1 AS rev FROM records')
      .get() as {
      rev: number;
    };
    this.db
      .prepare(
        `INSERT INTO records (user_id, type, id, data, rev) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (user_id, type, id) DO UPDATE SET data = excluded.data, rev = excluded.rev`,
      )
      .run(userId, change.type, change.record.id, JSON.stringify(change.record), rev);
  }

  listSince(userId: number, since: number, limit: number): StoredChange[] {
    const rows = this.db
      .prepare(
        'SELECT type, data, rev FROM records WHERE user_id = ? AND rev > ? ORDER BY rev LIMIT ?',
      )
      .all(userId, since, limit) as { type: string; data: string; rev: number }[];
    return rows.map((row) => ({
      change: { type: row.type, record: JSON.parse(row.data) } as SyncChange,
      rev: row.rev,
    }));
  }
}
