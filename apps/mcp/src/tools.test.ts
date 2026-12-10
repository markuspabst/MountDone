import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WeekStart } from '@mountdone/shared';
// Integration test against the real sync server over HTTP.
import { buildApp } from '../../server/src/app.ts';
import { loadConfig } from '../../server/src/config.ts';
import { openDatabase } from '../../server/src/infra/database.ts';
import { RemoteStore } from './remoteStore.ts';
import { registerTools } from './tools.ts';

const NOW = new Date(2026, 11, 10, 9, 0); // Thursday, local time
const TODAY = '2026-12-10';

let db: DatabaseSync;
let app: FastifyInstance;
let client: Client;
let baseUrl: string;

async function call(name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as { type: string; text: string }[])[0]?.text ?? '';
  if (result.isError) {
    throw new Error(text);
  }
  return JSON.parse(text);
}

beforeEach(async () => {
  db = openDatabase(':memory:');
  app = await buildApp(loadConfig({}), db, { logger: false });
  await app.listen({ host: '127.0.0.1', port: 0 });
  baseUrl = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;

  const session = (
    await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'alice', password: 'password123' },
    })
  ).json<{ token: string }>().token;
  const { token } = (
    await app.inject({
      method: 'POST',
      url: '/api/tokens',
      headers: { authorization: `Bearer ${session}` },
      payload: { name: 'Claude' },
    })
  ).json<{ token: string }>();

  const server = new McpServer({ name: 'mountdone', version: 'test' });
  registerTools(server, {
    store: new RemoteStore(baseUrl, token),
    weekStart: WeekStart.Monday,
    now: () => NOW,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  client = new Client({ name: 'test', version: 'test' });
  await client.connect(clientTransport);
});

afterEach(async () => {
  await client.close();
  await app.close();
  db.close();
});

describe('MountDone MCP tools', () => {
  it('lists the expected tools', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'add_milestone',
      'complete_task',
      'create_goal',
      'create_tasks',
      'delete_task',
      'get_overview',
      'get_week',
      'list_goals',
      'list_tasks',
      'save_weekly_review',
      'update_goal',
      'update_milestone',
      'update_task',
    ]);
  });

  it('fills goals and tasks, and reads them back', async () => {
    const { created: goal } = await call('create_goal', {
      title: 'Launch portal',
      milestones: ['Beta live'],
    });
    await call('create_tasks', {
      tasks: [
        { title: 'Write spec', goal_id: goal.id, scheduled_date: TODAY, priority: 'high' },
        { title: 'Old thing', scheduled_date: '2026-12-01' },
        { title: 'Someday' },
      ],
    });

    const overview = await call('get_overview');
    expect(overview.today).toBe(TODAY);
    expect(overview.today_tasks.map((t: { title: string }) => t.title)).toEqual(['Write spec']);
    expect(overview.today_tasks[0].goal).toBe('Launch portal');
    expect(overview.overdue_tasks.map((t: { title: string }) => t.title)).toEqual(['Old thing']);
    expect(overview.unscheduled_open_tasks).toBe(1);

    const [listed] = await call('list_goals');
    expect(listed.milestones.map((m: { title: string }) => m.title)).toEqual(['Beta live']);
    expect(listed.progress.tasksTotal).toBe(1);
  });

  it('plans, completes and deletes tasks; visible to other clients via sync', async () => {
    const { created } = await call('create_tasks', { tasks: [{ title: 'A' }, { title: 'B' }] });
    const [a, b] = created;

    await call('update_task', { task_id: a.id, scheduled_date: TODAY });
    await call('complete_task', { task_id: a.id });
    await call('delete_task', { task_id: b.id });

    const done = await call('list_tasks', { status: 'done' });
    expect(done.tasks.map((t: { title: string }) => t.title)).toEqual(['A']);
    expect((await call('list_tasks', { status: 'all' })).total).toBe(1);

    const week = await call('get_week');
    expect(week.week_start).toBe('2026-12-07');
    expect(week.completed_tasks.map((t: { title: string }) => t.title)).toEqual(['A']);
  });

  it('saves the weekly review', async () => {
    const { created: goal } = await call('create_goal', { title: 'G' });
    await call('save_weekly_review', { reflection: 'Solid week', next_week_focus: [goal.id] });
    const week = await call('get_week', { week_start: TODAY });
    expect(week.review).toEqual({ reflection: 'Solid week', next_week_focus: [goal.id] });
  });

  it('handles concurrent calls', async () => {
    await Promise.all(
      ['a', 'b', 'c', 'd'].map((title) => call('create_tasks', { tasks: [{ title }] })),
    );
    expect((await call('list_tasks')).total).toBe(4);
  });

  it('rejects unknown goals with an actionable error', async () => {
    await expect(
      call('create_tasks', { tasks: [{ title: 'x', goal_id: 'nope' }] }),
    ).rejects.toThrow('Use list_goals');
  });
});
