import type { DatabaseSync } from 'node:sqlite';
import { incomingWins } from '@mountdone/shared';
import type { SyncRequest, SyncResponse } from '@mountdone/shared';
import { transaction } from '../infra/database.ts';
import type { RecordRepository } from '../infra/recordRepository.ts';

export const PULL_PAGE_SIZE = 500;

export class SyncService {
  private readonly db: DatabaseSync;
  private readonly records: RecordRepository;

  constructor(db: DatabaseSync, records: RecordRepository) {
    this.db = db;
    this.records = records;
  }

  /**
   * Applies pushed changes with last-write-wins, then returns stored changes after `since`.
   * Idempotent: re-pushing a change that is already stored does not create a new revision.
   */
  sync(userId: number, request: SyncRequest): SyncResponse {
    transaction(this.db, () => {
      for (const change of request.changes) {
        const existing = this.records.find(userId, change.type, change.record.id);
        if (incomingWins(existing, change.record)) {
          this.records.upsert(userId, change);
        }
      }
    });

    const page = this.records.listSince(userId, request.since, PULL_PAGE_SIZE + 1);
    const hasMore = page.length > PULL_PAGE_SIZE;
    const returned = page.slice(0, PULL_PAGE_SIZE);
    return {
      changes: returned.map((c) => c.change),
      cursor: returned.at(-1)?.rev ?? request.since,
      hasMore,
    };
  }
}
