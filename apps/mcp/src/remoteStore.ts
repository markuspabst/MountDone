import { incomingWins, MAX_SYNC_BATCH, SyncResponseSchema } from '@mountdone/shared';
import type {
  EntityOf,
  EntityStore,
  RecordType,
  SyncChange,
  SyncRequest,
  SyncResponse,
} from '@mountdone/shared';

/**
 * EntityStore backed by the MountDone sync server.
 * Keeps an in-memory mirror of the server state; writes go to the server immediately.
 * The MCP SDK runs tool calls concurrently, so server exchanges are serialized to keep the
 * cursor monotonic.
 */
export class RemoteStore implements EntityStore {
  private readonly serverUrl: string;
  private readonly token: string;
  private readonly records = new Map<string, SyncChange>();
  private cursor = 0;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(serverUrl: string, token: string) {
    this.serverUrl = serverUrl;
    this.token = token;
  }

  /** Pulls all server changes since the last call. */
  async refresh(): Promise<void> {
    await this.exchange([]);
  }

  async get<T extends RecordType>(type: T, id: string): Promise<EntityOf<T> | undefined> {
    return this.records.get(`${type}:${id}`)?.record as EntityOf<T> | undefined;
  }

  async list<T extends RecordType>(type: T): Promise<EntityOf<T>[]> {
    const result: EntityOf<T>[] = [];
    for (const change of this.records.values()) {
      if (change.type === type && change.record.deletedAt === null) {
        result.push(change.record as EntityOf<T>);
      }
    }
    return result;
  }

  async save(changes: readonly SyncChange[]): Promise<void> {
    for (let i = 0; i < changes.length; i += MAX_SYNC_BATCH) {
      await this.exchange(changes.slice(i, i + MAX_SYNC_BATCH));
    }
  }

  /** Pushes `changes`, then pulls pages until the server has nothing newer. Runs one at a time. */
  private exchange(changes: SyncChange[]): Promise<void> {
    const run = this.queue.then(() => this.exchangeNow(changes));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async exchangeNow(changes: SyncChange[]): Promise<void> {
    let pending = changes;
    for (;;) {
      const response = await this.post({ since: this.cursor, changes: pending });
      pending = [];
      for (const change of response.changes) {
        const key = `${change.type}:${change.record.id}`;
        if (incomingWins(this.records.get(key)?.record, change.record)) {
          this.records.set(key, change);
        }
      }
      this.cursor = response.cursor;
      if (!response.hasMore) {
        return;
      }
    }
  }

  private async post(request: SyncRequest): Promise<SyncResponse> {
    const url = new URL('/api/sync', this.serverUrl);
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.token}` },
        body: JSON.stringify(request),
      });
    } catch (error) {
      throw new Error(`Cannot reach MountDone server at ${this.serverUrl}`, { cause: error });
    }
    const payload: unknown = await response.json().catch(() => null);
    if (response.status === 401) {
      throw new Error(
        'MountDone rejected the token. Create a new agent token in Settings → Account.',
      );
    }
    if (!response.ok) {
      const message = (payload as { error?: string } | null)?.error ?? `HTTP ${response.status}`;
      throw new Error(`MountDone server error: ${message}`);
    }
    return SyncResponseSchema.parse(payload);
  }
}
