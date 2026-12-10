import { beforeEach, describe, expect, it } from 'vitest';
import {
  addMilestone,
  createGoal,
  createTask,
  deleteGoal,
  moveTask,
  RecordType,
  runningEntry,
  saveReview,
  setTaskDone,
  startTimer,
  stopTimer,
} from '@mountdone/shared';
import { MountDoneDb } from '../infra/db.ts';
import { Store } from '../infra/store.ts';
import { exportBackup, importBackup } from './backup.ts';

let store: Store;
let dbCount = 0;

beforeEach(() => {
  dbCount += 1;
  store = new Store(new MountDoneDb(`test-${dbCount}`));
});

const at = (minutes: number) => new Date(Date.UTC(2026, 11, 10, 8, minutes));

describe('tasks', () => {
  it('creates tasks and queues them for sync', async () => {
    const goal = await createGoal(store, { title: 'Ship v1' });
    const task = await createTask(store, {
      title: 'Write spec',
      goalId: goal.id,
      scheduledDate: '2026-12-10',
    });
    expect(task.order).toBe(0);
    expect(await store.pendingCount()).toBe(2);
  });

  it('moves tasks between days and before other tasks', async () => {
    const a = await createTask(store, { title: 'a', scheduledDate: '2026-12-10' });
    const b = await createTask(store, { title: 'b', scheduledDate: '2026-12-10' });
    const c = await createTask(store, { title: 'c', scheduledDate: null });

    await moveTask(store, c.id, '2026-12-10', b.id);
    await moveTask(store, b.id, '2026-12-10', a.id);

    const day = (await store.list(RecordType.Task))
      .filter((t) => t.scheduledDate === '2026-12-10')
      .sort((x, y) => x.order - y.order)
      .map((t) => t.title);
    expect(day).toEqual(['b', 'a', 'c']);
  });

  it('completing a task stops its running timer', async () => {
    const task = await createTask(store, { title: 'focus' });
    await startTimer(store, task.id, at(0));
    await setTaskDone(store, task.id, true, at(25));

    expect(await runningEntry(store)).toBeUndefined();
    const [entry] = await store.list(RecordType.TimeEntry);
    expect(entry?.endedAt).toBe(at(25).toISOString());
    expect((await store.get(RecordType.Task, task.id))?.completedAt).toBe(at(25).toISOString());
  });
});

describe('updatedAt ordering', () => {
  it('increases on every edit, even at the same instant or with a clock that is behind', async () => {
    const task = await createTask(store, { title: 't' }, at(10));
    await moveTask(store, task.id, '2026-12-10', null, at(10));
    await setTaskDone(store, task.id, true, at(10));
    await setTaskDone(store, task.id, false, at(5));

    const stored = await store.get(RecordType.Task, task.id);
    expect(stored?.status).toBe('todo');
    expect(Date.parse(stored!.updatedAt)).toBe(at(10).getTime() + 3);
  });
});

describe('timer', () => {
  it('allows only one running timer', async () => {
    const a = await createTask(store, { title: 'a' });
    const b = await createTask(store, { title: 'b' });
    await startTimer(store, a.id, at(0));
    await startTimer(store, b.id, at(10));

    const entries = await store.list(RecordType.TimeEntry);
    expect(entries.filter((e) => e.endedAt === null).map((e) => e.taskId)).toEqual([b.id]);

    await stopTimer(store, at(20));
    expect(await runningEntry(store)).toBeUndefined();
  });
});

describe('goals', () => {
  it('deleting a goal tombstones milestones and unlinks tasks', async () => {
    const goal = await createGoal(store, { title: 'g' });
    await addMilestone(store, goal.id, 'm');
    const task = await createTask(store, { title: 't', goalId: goal.id });

    await deleteGoal(store, goal.id);

    expect(await store.list(RecordType.Goal)).toEqual([]);
    expect(await store.list(RecordType.Milestone)).toEqual([]);
    expect((await store.get(RecordType.Task, task.id))?.goalId).toBeNull();
  });
});

describe('reviews', () => {
  it('keeps one review per week', async () => {
    await saveReview(store, '2026-12-07', { reflection: 'first', nextWeekFocus: [] }, at(0));
    await saveReview(store, '2026-12-07', { reflection: 'second', nextWeekFocus: [] }, at(5));
    const reviews = await store.list(RecordType.WeeklyReview);
    expect(reviews).toHaveLength(1);
    expect(reviews[0]?.reflection).toBe('second');
    expect(reviews[0]?.createdAt).toBe(at(0).toISOString());
  });
});

describe('backup', () => {
  it('round-trips data into an empty store', async () => {
    await createGoal(store, { title: 'g' });
    await createTask(store, { title: 't' });
    const json = await exportBackup(store);

    const other = new Store(new MountDoneDb(`test-import-${dbCount}`));
    expect(await importBackup(other, json)).toBe(2);
    expect((await other.list(RecordType.Task)).map((t) => t.title)).toEqual(['t']);
    expect(await other.pendingCount()).toBe(2);
  });

  it('rejects foreign files', async () => {
    await expect(importBackup(store, '{"hello":1}')).rejects.toThrow('Not a MountDone backup');
    await expect(importBackup(store, 'nope')).rejects.toThrow('not valid JSON');
  });
});
