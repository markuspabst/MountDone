import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
import type { SyncChange, SyncResponse, Task } from '@mountdone/shared';
import { buildApp } from './app.ts';
import { loadConfig } from './config.ts';
import { migrate, openDatabase } from './infra/database.ts';

const T1 = '2026-12-10T08:00:00.000Z';
const T2 = '2026-12-10T09:00:00.000Z';

function taskChange(
  id: string,
  title: string,
  updatedAt: string,
  deletedAt: string | null = null,
): SyncChange {
  const record: Task = {
    id,
    createdAt: T1,
    updatedAt,
    deletedAt,
    title,
    notes: '',
    goalId: null,
    status: 'todo',
    priority: 'normal',
    scheduledDate: '2026-12-10',
    estimateMinutes: null,
    order: 0,
    completedAt: null,
  };
  return { type: 'task', record };
}

let db: DatabaseSync;
let app: FastifyInstance;

async function register(username: string): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload: { username, password: 'correct horse battery' },
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json<{ token: string }>().token;
}

async function sync(token: string, since: number, changes: SyncChange[]): Promise<SyncResponse> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/sync',
    headers: { authorization: `Bearer ${token}` },
    payload: { since, changes },
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json<SyncResponse>();
}

beforeEach(async () => {
  db = openDatabase(':memory:');
  app = await buildApp(loadConfig({}), db, { logger: false });
});

afterEach(async () => {
  await app.close();
  db.close();
});

describe('auth', () => {
  it('registers, logs in, rejects duplicates and wrong passwords', async () => {
    await register('alice');

    const duplicate = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'ALICE', password: 'whatever123' },
    });
    expect(duplicate.statusCode).toBe(409);

    const wrong = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'alice', password: 'wrong password' },
    });
    expect(wrong.statusCode).toBe(401);

    const ok = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'alice', password: 'correct horse battery' },
    });
    expect(ok.statusCode).toBe(200);
  });

  it('rejects registration when disabled', async () => {
    await app.close();
    app = await buildApp(loadConfig({ ALLOW_REGISTRATION: 'false' }), db, { logger: false });
    const config = await app.inject({ method: 'GET', url: '/api/auth/config' });
    expect(config.json()).toEqual({ allowRegistration: false });
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'bob', password: 'password123' },
    });
    expect(res.statusCode).toBe(403);
  });

  it('requires a valid session for sync and invalidates it on logout', async () => {
    const anonymous = await app.inject({
      method: 'POST',
      url: '/api/sync',
      payload: { since: 0, changes: [] },
    });
    expect(anonymous.statusCode).toBe(401);

    const token = await register('alice');
    await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { authorization: `Bearer ${token}` },
    });
    const afterLogout = await app.inject({
      method: 'POST',
      url: '/api/sync',
      headers: { authorization: `Bearer ${token}` },
      payload: { since: 0, changes: [] },
    });
    expect(afterLogout.statusCode).toBe(401);
  });
});

describe('sync', () => {
  it('pushes from one device and pulls on another', async () => {
    const token = await register('alice');
    const first = await sync(token, 0, [taskChange('t1', 'Write plan', T1)]);
    expect(first.cursor).toBeGreaterThan(0);

    const second = await sync(token, 0, []);
    expect(second.changes).toEqual([taskChange('t1', 'Write plan', T1)]);

    const incremental = await sync(token, second.cursor, []);
    expect(incremental.changes).toEqual([]);
    expect(incremental.cursor).toBe(second.cursor);
  });

  it('keeps the newest write and propagates tombstones', async () => {
    const token = await register('alice');
    await sync(token, 0, [taskChange('t1', 'new', T2)]);
    await sync(token, 0, [taskChange('t1', 'stale', T1)]);
    expect((await sync(token, 0, [])).changes).toEqual([taskChange('t1', 'new', T2)]);

    const deleted = taskChange('t1', 'new', '2026-12-10T10:00:00.000Z', '2026-12-10T10:00:00.000Z');
    await sync(token, 0, [deleted]);
    expect((await sync(token, 0, [])).changes).toEqual([deleted]);
  });

  it('treats re-pushed changes as no-ops', async () => {
    const token = await register('alice');
    const { cursor } = await sync(token, 0, [taskChange('t1', 'a', T1)]);
    const again = await sync(token, cursor, [taskChange('t1', 'a', T1)]);
    expect(again.changes).toEqual([]);
    expect(again.cursor).toBe(cursor);
  });

  it('isolates users', async () => {
    const alice = await register('alice');
    const bob = await register('bob');
    await sync(alice, 0, [taskChange('t1', 'secret', T1)]);
    expect((await sync(bob, 0, [])).changes).toEqual([]);
  });

  it('rejects invalid payloads', async () => {
    const token = await register('alice');
    const res = await app.inject({
      method: 'POST',
      url: '/api/sync',
      headers: { authorization: `Bearer ${token}` },
      payload: { since: 0, changes: [{ type: 'task', record: { id: 'x' } }] },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe('api tokens', () => {
  async function createToken(sessionToken: string, name: string) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/tokens',
      headers: { authorization: `Bearer ${sessionToken}` },
      payload: { name },
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<{ id: number; token: string }>();
  }

  it('lets an agent token sync and records its use', async () => {
    const session = await register('alice');
    const { id, token } = await createToken(session, 'Claude');
    expect(token.startsWith('mdt_')).toBe(true);

    await sync(token, 0, [taskChange('t1', 'from agent', T1)]);
    expect((await sync(session, 0, [])).changes).toEqual([taskChange('t1', 'from agent', T1)]);

    const list = await app.inject({
      method: 'GET',
      url: '/api/tokens',
      headers: { authorization: `Bearer ${session}` },
    });
    const tokens = list.json<{ id: number; name: string; lastUsedAt: string | null }[]>();
    expect(tokens).toHaveLength(1);
    expect(tokens[0]).toMatchObject({ id, name: 'Claude' });
    expect(tokens[0]?.lastUsedAt).not.toBeNull();
    expect(JSON.stringify(tokens)).not.toContain(token);
  });

  it('rejects revoked tokens and token management with an agent token', async () => {
    const session = await register('alice');
    const { id, token } = await createToken(session, 'Claude');

    const mintWithAgent = await app.inject({
      method: 'POST',
      url: '/api/tokens',
      headers: { authorization: `Bearer ${token}` },
      payload: { name: 'escalate' },
    });
    expect(mintWithAgent.statusCode).toBe(401);

    const revoke = await app.inject({
      method: 'DELETE',
      url: `/api/tokens/${id}`,
      headers: { authorization: `Bearer ${session}` },
    });
    expect(revoke.statusCode).toBe(204);

    const afterRevoke = await app.inject({
      method: 'POST',
      url: '/api/sync',
      headers: { authorization: `Bearer ${token}` },
      payload: { since: 0, changes: [] },
    });
    expect(afterRevoke.statusCode).toBe(401);
  });

  it('does not let users revoke tokens of others', async () => {
    const alice = await register('alice');
    const bob = await register('bob');
    const { id } = await createToken(alice, 'Claude');
    const res = await app.inject({
      method: 'DELETE',
      url: `/api/tokens/${id}`,
      headers: { authorization: `Bearer ${bob}` },
    });
    expect(res.statusCode).toBe(404);
  });
});

describe('migrations', () => {
  it('migrates down to an empty schema and back up', () => {
    migrate(db, 0);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
    expect(tables).toEqual([]);
    migrate(db, 2);
    expect(
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all(),
    ).toHaveLength(4);
    expect(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'records_rev'")
        .get(),
    ).toBeDefined();
  });
});
