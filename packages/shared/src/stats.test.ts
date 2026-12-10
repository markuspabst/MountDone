import { describe, expect, it } from 'vitest';
import {
  formatClock,
  formatDuration,
  goalProgress,
  MS_PER_HOUR,
  stalledGoals,
  tasksCompletedIn,
  trackedMsByGoal,
  UNASSIGNED,
} from './stats.ts';
import type { Goal, Milestone, Task, TimeEntry } from './schemas.ts';

const T0 = '2026-12-07T00:00:00.000Z';
const base = { createdAt: T0, updatedAt: T0, deletedAt: null };

function goal(id: string, overrides: Partial<Goal> = {}): Goal {
  const defaults: Goal = {
    ...base,
    id,
    title: id,
    description: '',
    status: 'active',
    targetDate: null,
    color: '#336699',
    order: 0,
  };
  return { ...defaults, ...overrides };
}

function task(id: string, overrides: Partial<Task> = {}): Task {
  const defaults: Task = {
    ...base,
    id,
    title: id,
    notes: '',
    goalId: null,
    status: 'todo',
    priority: 'normal',
    scheduledDate: null,
    estimateMinutes: null,
    order: 0,
    completedAt: null,
  };
  return { ...defaults, ...overrides };
}

function entry(
  id: string,
  startedAt: string,
  endedAt: string | null,
  overrides: Partial<TimeEntry> = {},
): TimeEntry {
  return { ...base, id, taskId: null, goalId: null, startedAt, endedAt, ...overrides };
}

const range = {
  start: new Date('2026-12-07T00:00:00.000Z'),
  end: new Date('2026-12-14T00:00:00.000Z'),
};
const now = new Date('2026-12-10T12:00:00.000Z');

describe('trackedMsByGoal', () => {
  it('attributes time via entry goal, else task goal, else unassigned', () => {
    const tasks = [task('t1', { goalId: 'g2' })];
    const entries = [
      entry('e1', '2026-12-08T09:00:00.000Z', '2026-12-08T10:00:00.000Z', { goalId: 'g1' }),
      entry('e2', '2026-12-08T10:00:00.000Z', '2026-12-08T12:00:00.000Z', { taskId: 't1' }),
      entry('e3', '2026-12-08T12:00:00.000Z', '2026-12-08T12:30:00.000Z'),
    ];
    const totals = trackedMsByGoal(entries, tasks, range, now);
    expect(totals.get('g1')).toBe(MS_PER_HOUR);
    expect(totals.get('g2')).toBe(2 * MS_PER_HOUR);
    expect(totals.get(UNASSIGNED)).toBe(MS_PER_HOUR / 2);
  });

  it('clips entries to the range and counts running entries until now', () => {
    const entries = [
      entry('e1', '2026-12-06T23:00:00.000Z', '2026-12-07T01:00:00.000Z', { goalId: 'g1' }),
      entry('e2', '2026-12-10T11:00:00.000Z', null, { goalId: 'g1' }),
    ];
    expect(trackedMsByGoal(entries, [], range, now).get('g1')).toBe(2 * MS_PER_HOUR);
  });

  it('ignores deleted entries', () => {
    const entries = [
      entry('e1', '2026-12-08T09:00:00.000Z', '2026-12-08T10:00:00.000Z', {
        goalId: 'g1',
        deletedAt: T0,
      }),
    ];
    expect(trackedMsByGoal(entries, [], range, now).size).toBe(0);
  });
});

describe('goal reports', () => {
  it('computes progress from live tasks and milestones', () => {
    const tasks = [
      task('a', { goalId: 'g1', status: 'done' }),
      task('b', { goalId: 'g1' }),
      task('c', { goalId: 'g1', status: 'done', deletedAt: T0 }),
    ];
    const milestones: Milestone[] = [
      { ...base, id: 'm1', goalId: 'g1', title: 'm', done: true, order: 0 },
    ];
    expect(goalProgress('g1', tasks, milestones)).toEqual({
      tasksDone: 1,
      tasksTotal: 2,
      milestonesDone: 1,
      milestonesTotal: 1,
    });
  });

  it('finds completed tasks and stalled goals', () => {
    const tasks = [
      task('a', { goalId: 'g1', status: 'done', completedAt: '2026-12-08T10:00:00.000Z' }),
      task('b', { goalId: 'g2', status: 'done', completedAt: '2026-12-01T10:00:00.000Z' }),
    ];
    const completed = tasksCompletedIn(tasks, range);
    expect(completed.map((t) => t.id)).toEqual(['a']);

    const goals = [goal('g1'), goal('g2'), goal('g3'), goal('g4', { status: 'paused' })];
    const stalled = stalledGoals(goals, new Map([['g3', 1]]), completed);
    expect(stalled.map((g) => g.id)).toEqual(['g2']);
  });
});

describe('formatting', () => {
  it('formats durations', () => {
    expect(formatDuration(0)).toBe('0m');
    expect(formatDuration(12 * 60_000)).toBe('12m');
    expect(formatDuration(MS_PER_HOUR + 5 * 60_000)).toBe('1h 05m');
    expect(formatClock(MS_PER_HOUR + 62_000)).toBe('01:01:02');
  });
});
