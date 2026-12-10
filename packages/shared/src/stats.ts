import { GoalStatus, TaskStatus } from './schemas.ts';
import type { Goal, Milestone, Task, TimeEntry } from './schemas.ts';

export const MS_PER_HOUR = 3_600_000;

/** Bucket key for time not linked to any goal. */
export const UNASSIGNED = 'unassigned';

/** Milliseconds of `entry` that fall inside [start, end). Running entries count up to `now`. */
export function overlapMs(entry: TimeEntry, start: Date, end: Date, now: Date): number {
  const entryStart = Date.parse(entry.startedAt);
  const entryEnd = entry.endedAt === null ? now.getTime() : Date.parse(entry.endedAt);
  const from = Math.max(entryStart, start.getTime());
  const to = Math.min(entryEnd, end.getTime());
  return Math.max(0, to - from);
}

/** The goal an entry counts toward: its own goal, else its task's goal. */
export function entryGoalId(entry: TimeEntry, tasksById: ReadonlyMap<string, Task>): string | null {
  if (entry.goalId !== null) {
    return entry.goalId;
  }
  if (entry.taskId === null) {
    return null;
  }
  return tasksById.get(entry.taskId)?.goalId ?? null;
}

/** Tracked milliseconds per goal id (or UNASSIGNED) inside [start, end). Deleted entries are ignored. */
export function trackedMsByGoal(
  entries: readonly TimeEntry[],
  tasks: readonly Task[],
  range: { start: Date; end: Date },
  now: Date,
): Map<string, number> {
  const tasksById = new Map(tasks.map((t) => [t.id, t]));
  const totals = new Map<string, number>();

  for (const entry of entries) {
    if (entry.deletedAt !== null) {
      continue;
    }
    const ms = overlapMs(entry, range.start, range.end, now);
    if (ms === 0) {
      continue;
    }
    const key = entryGoalId(entry, tasksById) ?? UNASSIGNED;
    totals.set(key, (totals.get(key) ?? 0) + ms);
  }
  return totals;
}

export interface GoalProgress {
  tasksDone: number;
  tasksTotal: number;
  milestonesDone: number;
  milestonesTotal: number;
}

export function goalProgress(
  goalId: string,
  tasks: readonly Task[],
  milestones: readonly Milestone[],
): GoalProgress {
  const goalTasks = tasks.filter((t) => t.goalId === goalId && t.deletedAt === null);
  const goalMilestones = milestones.filter((m) => m.goalId === goalId && m.deletedAt === null);
  return {
    tasksDone: goalTasks.filter((t) => t.status === TaskStatus.Done).length,
    tasksTotal: goalTasks.length,
    milestonesDone: goalMilestones.filter((m) => m.done).length,
    milestonesTotal: goalMilestones.length,
  };
}

export function tasksCompletedIn(
  tasks: readonly Task[],
  range: { start: Date; end: Date },
): Task[] {
  return tasks.filter((t) => {
    if (t.deletedAt !== null || t.completedAt === null) {
      return false;
    }
    const at = Date.parse(t.completedAt);
    return at >= range.start.getTime() && at < range.end.getTime();
  });
}

/** Active goals with neither tracked time nor completed tasks in the range. */
export function stalledGoals(
  goals: readonly Goal[],
  msByGoal: ReadonlyMap<string, number>,
  completed: readonly Task[],
): Goal[] {
  const goalsWithCompletions = new Set(completed.map((t) => t.goalId));
  return goals.filter(
    (g) =>
      g.deletedAt === null &&
      g.status === GoalStatus.Active &&
      !msByGoal.has(g.id) &&
      !goalsWithCompletions.has(g.id),
  );
}

/** `1h 05m`, `12m`, `0m`. */
export function formatDuration(ms: number): string {
  const totalMinutes = Math.floor(ms / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) {
    return `${minutes}m`;
  }
  return `${hours}h ${String(minutes).padStart(2, '0')}m`;
}

/** `01:02:03` for a running timer display. */
export function formatClock(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const parts = [
    Math.floor(totalSeconds / 3600),
    Math.floor(totalSeconds / 60) % 60,
    totalSeconds % 60,
  ];
  return parts.map((p) => String(p).padStart(2, '0')).join(':');
}
