import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createTask,
  incomingWins,
  RecordType,
  SyncRequestSchema,
  updateTask,
} from '@mountdone/shared';
import type { SyncChange, SyncResponse } from '@mountdone/shared';
import { MountDoneDb } from '../infra/db.ts';
import { Store } from '../infra/store.ts';
import { AuthMode, SyncEngine, SyncState } from './syncEngine.ts';

const SERVER = 'https://sync.example.test';
const CREDENTIALS = { username: 'alice', password: 'password123' };
const BOB = { username: 'bob', password: 'password123' };

/** Minimal stand-in for the sync server at the HTTP boundary. Real server behavior is tested in apps/server. */
function fakeServer(pageSize: number) {
  const recordsByUser = new Map<string, Map<string, { change: SyncChange; rev: number }>>();
  const validTokens = new Map<string, string>();
  let rev = 0;
  let failNext = false;

  const fetchStub = vi.fn(async (input: URL | string, init?: RequestInit): Promise<Response> => {
    if (failNext) {
      failNext = false;
      throw new TypeError('network down');
    }
    const path = new URL(input).pathname;
    if (path === '/api/auth/login' || path === '/api/auth/register') {
      const { username } = JSON.parse(String(init?.body)) as { username: string };
      const token = `token-${username}-${validTokens.size}`;
      validTokens.set(token, username);
      return Response.json({ token, username });
    }
    const auth = new Headers(init?.headers).get('authorization')?.replace('Bearer ', '') ?? '';
    const user = validTokens.get(auth);
    if (user === undefined) {
      return Response.json({ error: 'Not signed in' }, { status: 401 });
    }
    const records = recordsByUser.get(user) ?? new Map();
    recordsByUser.set(user, records);
    const request = SyncRequestSchema.parse(JSON.parse(String(init?.body)));
    for (const change of request.changes) {
      const key = `${change.type}:${change.record.id}`;
      if (incomingWins(records.get(key)?.change.record, change.record)) {
        rev += 1;
        records.set(key, { change, rev });
      }
    }
    const newer = [...records.values()]
      .filter((r) => r.rev > request.since)
      .sort((a, b) => a.rev - b.rev);
    const page = newer.slice(0, pageSize);
    const body: SyncResponse = {
      changes: page.map((r) => r.change),
      cursor: page.at(-1)?.rev ?? request.since,
      hasMore: newer.length > pageSize,
    };
    return Response.json(body);
  });

  return {
    fetchStub,
    failOnce: () => (failNext = true),
    expireSessions: () => validTokens.clear(),
    titlesOf: (user: string) =>
      [...(recordsByUser.get(user)?.values() ?? [])].map(
        (r) => (r.change.record as { title?: string }).title,
      ),
  };
}

let dbCount = 0;
function device(): { store: Store; engine: SyncEngine } {
  dbCount += 1;
  const store = new Store(new MountDoneDb(`sync-test-${dbCount}`));
  return { store, engine: new SyncEngine(store) };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('SyncEngine', () => {
  it('syncs local data between two devices, across multiple pages', async () => {
    const server = fakeServer(2);
    vi.stubGlobal('fetch', server.fetchStub);

    const laptop = device();
    await laptop.engine.connect(SERVER, CREDENTIALS, AuthMode.Register);
    for (const title of ['a', 'b', 'c', 'd', 'e']) {
      await createTask(laptop.store, { title });
    }
    await laptop.engine.syncNow();
    expect(await laptop.store.pendingCount()).toBe(0);

    const phone = device();
    await phone.engine.connect(SERVER, CREDENTIALS, AuthMode.Login);
    const titles = (await phone.store.list(RecordType.Task)).map((t) => t.title).sort();
    expect(titles).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(phone.engine.getStatus().state).toBe(SyncState.Idle);
  });

  it('propagates edits and keeps the newest one', async () => {
    const server = fakeServer(100);
    vi.stubGlobal('fetch', server.fetchStub);
    const laptop = device();
    const phone = device();
    await laptop.engine.connect(SERVER, CREDENTIALS, AuthMode.Register);
    const task = await createTask(laptop.store, { title: 'draft' });
    await laptop.engine.syncNow();
    await phone.engine.connect(SERVER, CREDENTIALS, AuthMode.Login);

    await updateTask(
      phone.store,
      task.id,
      { title: 'older' },
      new Date('2030-01-01T00:00:00.000Z'),
    );
    await updateTask(
      laptop.store,
      task.id,
      { title: 'newer' },
      new Date('2030-01-01T00:01:00.000Z'),
    );
    await phone.engine.syncNow();
    await laptop.engine.syncNow();
    await phone.engine.syncNow();

    expect((await phone.store.get(RecordType.Task, task.id))?.title).toBe('newer');
    expect((await laptop.store.get(RecordType.Task, task.id))?.title).toBe('newer');
  });

  it('reports network failures and retries with backoff', async () => {
    const server = fakeServer(100);
    vi.stubGlobal('fetch', server.fetchStub);
    const laptop = device();
    await laptop.engine.connect(SERVER, CREDENTIALS, AuthMode.Register);
    await createTask(laptop.store, { title: 'offline edit' });

    server.failOnce();
    await laptop.engine.syncNow();
    expect(laptop.engine.getStatus().state).toBe(SyncState.Error);
    expect(await laptop.store.pendingCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(5_000);
    await laptop.engine.syncNow();
    expect(laptop.engine.getStatus().state).toBe(SyncState.Idle);
    expect(await laptop.store.pendingCount()).toBe(0);
  });

  it('wipes local data on sign-out and never uploads it to another account', async () => {
    const server = fakeServer(100);
    vi.stubGlobal('fetch', server.fetchStub);
    const shared = device();
    await shared.engine.connect(SERVER, CREDENTIALS, AuthMode.Register);
    await createTask(shared.store, { title: 'alice private' });
    await shared.engine.syncNow();

    await shared.engine.disconnect();
    expect(shared.engine.getStatus().state).toBe(SyncState.SignedOut);
    expect(await shared.store.list(RecordType.Task)).toEqual([]);

    await shared.engine.connect(SERVER, BOB, AuthMode.Register);
    expect(await shared.store.list(RecordType.Task)).toEqual([]);
    expect(server.titlesOf('bob')).toEqual([]);
  });

  it('wipes cached data when a different user signs in after an expired session', async () => {
    const server = fakeServer(100);
    vi.stubGlobal('fetch', server.fetchStub);
    const shared = device();
    await shared.engine.connect(SERVER, CREDENTIALS, AuthMode.Register);
    await createTask(shared.store, { title: 'alice private' });
    server.expireSessions();
    await shared.engine.syncNow();
    expect(shared.engine.getStatus().state).toBe(SyncState.SignedOut);

    await shared.engine.connect(SERVER, BOB, AuthMode.Register);
    expect(await shared.store.list(RecordType.Task)).toEqual([]);
    expect(server.titlesOf('bob')).toEqual([]);
  });

  it('keeps unsynced changes when the same user signs in again after the session expired', async () => {
    const server = fakeServer(100);
    vi.stubGlobal('fetch', server.fetchStub);
    const laptop = device();
    await laptop.engine.connect(SERVER, CREDENTIALS, AuthMode.Register);
    server.expireSessions();
    await createTask(laptop.store, { title: 'written while expired' });
    await laptop.engine.syncNow();
    expect(laptop.engine.getStatus().state).toBe(SyncState.SignedOut);
    expect(await laptop.store.pendingCount()).toBe(1);

    await laptop.engine.connect(SERVER, CREDENTIALS, AuthMode.Login);
    expect(await laptop.store.pendingCount()).toBe(0);
    expect(server.titlesOf('alice')).toEqual(['written while expired']);
  });
});
