import { MAX_SYNC_BATCH } from '@mountdone/shared';
import type { ApiToken, CreatedApiToken, Credentials } from '@mountdone/shared';
import type { Store } from '../infra/store.ts';
import * as client from '../infra/syncClient.ts';
import { SyncHttpError } from '../infra/syncClient.ts';

export const SyncState = {
  /** Loading the saved account; the UI shows nothing yet. */
  Starting: 'starting',
  /** No valid session; the UI shows the login page. */
  SignedOut: 'signedOut',
  Idle: 'idle',
  Syncing: 'syncing',
  Error: 'error',
} as const;
export type SyncState = (typeof SyncState)[keyof typeof SyncState];

export interface SyncStatus {
  state: SyncState;
  serverUrl: string | null;
  username: string | null;
  lastSyncedAt: string | null;
  error: string | null;
}

interface Account {
  serverUrl: string;
  username: string;
  /** Null after the session expired; local data and outbox are kept for the same user. */
  token: string | null;
}

interface SignedInAccount extends Account {
  token: string;
}

const ACCOUNT_KEY = 'sync.account';
const CURSOR_KEY = 'sync.cursor';
const LAST_SYNCED_KEY = 'sync.lastSyncedAt';

/** Short debounce so bursts of edits go to the server in one request. */
const LOCAL_CHANGE_DELAY_MS = 1_000;
const MAX_RETRIES = 5;
const RETRY_BASE_MS = 5_000;
const RETRY_CAP_MS = 5 * 60_000;
const HTTP_UNAUTHORIZED = 401;

export const AuthMode = { Login: 'login', Register: 'register' } as const;
export type AuthMode = (typeof AuthMode)[keyof typeof AuthMode];

/**
 * Owns the user's session and keeps the local cache in sync with the server, which is the source
 * of truth. Local data always belongs to the signed-in user and is wiped on sign-out or user switch.
 * Pushes the outbox and pulls remote changes in pages until both are drained.
 * Not thread-safe across tabs: each tab syncs independently; the server's LWW makes that safe.
 */
export class SyncEngine {
  private readonly store: Store;
  private status: SyncStatus = {
    state: SyncState.Starting,
    serverUrl: null,
    username: null,
    lastSyncedAt: null,
    error: null,
  };
  private readonly listeners = new Set<() => void>();
  private running: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private retries = 0;

  constructor(store: Store) {
    this.store = store;
  }

  /** Loads the saved account and starts syncing on local changes and when the device comes online. */
  async start(): Promise<void> {
    const account = await this.store.getMeta<Account>(ACCOUNT_KEY);
    const lastSyncedAt = (await this.store.getMeta<string>(LAST_SYNCED_KEY)) ?? null;
    const signedIn = account?.token !== undefined && account.token !== null;
    this.setStatus({
      state: signedIn ? SyncState.Idle : SyncState.SignedOut,
      serverUrl: account?.serverUrl ?? null,
      username: account?.username ?? null,
      lastSyncedAt,
    });
    this.store.onLocalChange(() => this.schedule(LOCAL_CHANGE_DELAY_MS));
    globalThis.addEventListener?.('online', () => void this.syncNow());
    if (signedIn) {
      void this.syncNow();
    }
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getStatus = (): SyncStatus => this.status;

  async connect(serverUrl: string, credentials: Credentials, mode: AuthMode): Promise<void> {
    const url = new URL(serverUrl).origin;
    const session =
      mode === AuthMode.Register
        ? await client.register(url, credentials)
        : await client.login(url, credentials);
    const previous = await this.store.getMeta<Account>(ACCOUNT_KEY);

    await this.store.setMeta(ACCOUNT_KEY, {
      serverUrl: url,
      username: session.username,
      token: session.token,
    });
    if (previous?.serverUrl !== url || previous.username !== session.username) {
      // Another user's cached data must never be shown or uploaded to this account.
      await this.resetLocalData();
    }
    this.setStatus({
      state: SyncState.Idle,
      serverUrl: url,
      username: session.username,
      error: null,
    });
    await this.syncNow();
  }

  /** Signs out and wipes local data. Callers should sync first; unsynced changes are lost. */
  async disconnect(): Promise<void> {
    const account = await this.store.getMeta<Account>(ACCOUNT_KEY);
    this.clearTimer();
    await this.resetLocalData();
    await this.store.deleteMeta(ACCOUNT_KEY);
    this.setStatus({
      state: SyncState.SignedOut,
      serverUrl: null,
      username: null,
      lastSyncedAt: null,
      error: null,
    });
    if (account?.token) {
      await client.logout(account.serverUrl, account.token).catch((error: unknown) => {
        console.warn('Logout request failed; session expires on its own', error);
      });
    }
  }

  private async resetLocalData(): Promise<void> {
    await this.store.clearAll();
    await this.store.deleteMeta(CURSOR_KEY);
    await this.store.deleteMeta(LAST_SYNCED_KEY);
  }

  pendingChanges(): Promise<number> {
    return this.store.pendingCount();
  }

  /** Whether the server accepts new accounts; the login page hides sign-up otherwise. */
  registrationAllowed(serverUrl: string): Promise<boolean> {
    return client.authConfig(serverUrl).then((config) => config.allowRegistration);
  }

  /** Agent tokens let tools such as the MCP server sync on behalf of this account. */
  async listAgentTokens(): Promise<ApiToken[]> {
    const account = await this.requireAccount();
    return client.listApiTokens(account.serverUrl, account.token);
  }

  async createAgentToken(name: string): Promise<CreatedApiToken> {
    const account = await this.requireAccount();
    return client.createApiToken(account.serverUrl, account.token, name);
  }

  async revokeAgentToken(id: number): Promise<void> {
    const account = await this.requireAccount();
    await client.revokeApiToken(account.serverUrl, account.token, id);
  }

  private async requireAccount(): Promise<SignedInAccount> {
    const account = await this.store.getMeta<Account>(ACCOUNT_KEY);
    if (account?.token === undefined || account.token === null) {
      throw new Error('Not signed in');
    }
    return account as SignedInAccount;
  }

  /** Runs one sync; concurrent calls share the in-flight run. */
  syncNow(): Promise<void> {
    this.running ??= this.run().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async run(): Promise<void> {
    const account = await this.store.getMeta<Account>(ACCOUNT_KEY);
    if (account?.token === undefined || account.token === null) {
      return;
    }
    this.clearTimer();
    this.setStatus({ state: SyncState.Syncing });
    try {
      await this.drain(account as SignedInAccount);
      const now = new Date().toISOString();
      await this.store.setMeta(LAST_SYNCED_KEY, now);
      this.retries = 0;
      this.setStatus({ state: SyncState.Idle, lastSyncedAt: now, error: null });
    } catch (error) {
      await this.handleFailure(error);
    }
  }

  private async drain(account: SignedInAccount): Promise<void> {
    for (;;) {
      const since = (await this.store.getMeta<number>(CURSOR_KEY)) ?? 0;
      const { changes, entries } = await this.store.pendingChanges(MAX_SYNC_BATCH);
      const response = await client.sync(account.serverUrl, account.token, { since, changes });

      await this.store.merge(response.changes, { queueForSync: false });
      await this.store.acknowledge(entries);
      await this.store.setMeta(CURSOR_KEY, response.cursor);

      const morePending = (await this.store.pendingCount()) > 0 && entries.length > 0;
      if (!response.hasMore && !morePending) {
        return;
      }
    }
  }

  private async handleFailure(error: unknown): Promise<void> {
    const message = error instanceof Error ? error.message : String(error);
    console.error('Sync failed', error);

    if (error instanceof SyncHttpError && error.status === HTTP_UNAUTHORIZED) {
      // Keep user, cache and outbox so signing in again as the same user loses nothing.
      const account = await this.store.getMeta<Account>(ACCOUNT_KEY);
      if (account !== undefined) {
        await this.store.setMeta(ACCOUNT_KEY, { ...account, token: null });
      }
      this.setStatus({
        state: SyncState.SignedOut,
        error: 'Session expired. Please sign in again.',
      });
      return;
    }
    this.setStatus({ state: SyncState.Error, error: message });
    if (error instanceof SyncHttpError && error.transient && this.retries < MAX_RETRIES) {
      this.retries += 1;
      this.schedule(Math.min(RETRY_BASE_MS * 2 ** (this.retries - 1), RETRY_CAP_MS));
    }
  }

  private schedule(delayMs: number): void {
    if (this.status.state === SyncState.SignedOut || this.status.state === SyncState.Starting) {
      return;
    }
    this.clearTimer();
    this.timer = setTimeout(() => void this.syncNow(), delayMs);
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private setStatus(patch: Partial<SyncStatus>): void {
    this.status = { ...this.status, ...patch };
    this.listeners.forEach((listener) => listener());
  }
}
