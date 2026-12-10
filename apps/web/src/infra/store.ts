import { incomingWins, RecordType } from '@mountdone/shared';
import type { AnyEntity, EntityOf, EntityStore, SyncChange } from '@mountdone/shared';
import type { Table } from 'dexie';
import { TABLE_BY_TYPE } from './db.ts';
import type { MountDoneDb, OutboxEntry } from './db.ts';

const ALL_TYPES = Object.values(RecordType);

/**
 * Local persistence for all entities plus the sync outbox.
 * Every local write is queued in the outbox; remote writes are not.
 */
export class Store implements EntityStore {
  private readonly db: MountDoneDb;
  private readonly localChangeListeners = new Set<() => void>();

  constructor(db: MountDoneDb) {
    this.db = db;
  }

  private table<T extends RecordType>(type: T): Table<EntityOf<T>, string> {
    return this.db[TABLE_BY_TYPE[type]] as unknown as Table<EntityOf<T>, string>;
  }

  private allTables(): Table[] {
    return [...ALL_TYPES.map((t) => this.table(t) as Table), this.db.outbox];
  }

  /** Called after each local write, e.g. to schedule a sync. */
  onLocalChange(listener: () => void): () => void {
    this.localChangeListeners.add(listener);
    return () => this.localChangeListeners.delete(listener);
  }

  async get<T extends RecordType>(type: T, id: string): Promise<EntityOf<T> | undefined> {
    return this.table(type).get(id);
  }

  /** All records of a type, excluding tombstones. */
  async list<T extends RecordType>(type: T): Promise<EntityOf<T>[]> {
    return this.table(type)
      .filter((r) => r.deletedAt === null)
      .toArray();
  }

  async save(changes: readonly SyncChange[]): Promise<void> {
    await this.db.transaction('rw', this.allTables(), async () => {
      for (const { type, record } of changes) {
        await this.table(type).put(record);
        await this.db.outbox.put({ type, id: record.id, updatedAt: record.updatedAt });
      }
    });
    this.localChangeListeners.forEach((listener) => listener());
  }

  /** Applies changes with last-write-wins. Returns how many records changed. */
  async merge(changes: readonly SyncChange[], options: { queueForSync: boolean }): Promise<number> {
    let applied = 0;
    await this.db.transaction('rw', this.allTables(), async () => {
      for (const { type, record } of changes) {
        const existing: AnyEntity | undefined = await this.table(type).get(record.id);
        if (!incomingWins(existing, record)) {
          continue;
        }
        await this.table(type).put(record);
        if (options.queueForSync) {
          await this.db.outbox.put({ type, id: record.id, updatedAt: record.updatedAt });
        }
        applied += 1;
      }
    });
    if (options.queueForSync && applied > 0) {
      this.localChangeListeners.forEach((listener) => listener());
    }
    return applied;
  }

  async pendingChanges(limit: number): Promise<{ changes: SyncChange[]; entries: OutboxEntry[] }> {
    const entries = await this.db.outbox.limit(limit).toArray();
    const changes: SyncChange[] = [];
    for (const entry of entries) {
      const record = await this.table(entry.type).get(entry.id);
      if (record === undefined) {
        throw new Error(`Outbox references missing ${entry.type} ${entry.id}`);
      }
      changes.push({ type: entry.type, record } as SyncChange);
    }
    return { changes, entries };
  }

  async pendingCount(): Promise<number> {
    return this.db.outbox.count();
  }

  /** Removes acknowledged entries, keeping any that were re-queued by a newer local edit meanwhile. */
  async acknowledge(entries: readonly OutboxEntry[]): Promise<void> {
    await this.db.transaction('rw', this.db.outbox, async () => {
      for (const entry of entries) {
        const current = await this.db.outbox.get([entry.type, entry.id]);
        if (current?.updatedAt === entry.updatedAt) {
          await this.db.outbox.delete([entry.type, entry.id]);
        }
      }
    });
  }

  /** Every record including tombstones, for backup. */
  async exportAll(): Promise<SyncChange[]> {
    const changes: SyncChange[] = [];
    for (const type of ALL_TYPES) {
      const records = await this.table(type).toArray();
      changes.push(...records.map((record) => ({ type, record }) as SyncChange));
    }
    return changes;
  }

  /** Removes all entities and pending changes (not device settings). */
  async clearAll(): Promise<void> {
    await this.db.transaction('rw', this.allTables(), async () => {
      await Promise.all(this.allTables().map((table) => table.clear()));
    });
  }

  async getMeta<T>(key: string): Promise<T | undefined> {
    return (await this.db.meta.get(key))?.value as T | undefined;
  }

  async setMeta(key: string, value: unknown): Promise<void> {
    await this.db.meta.put({ key, value });
  }

  async deleteMeta(key: string): Promise<void> {
    await this.db.meta.delete(key);
  }
}
