import {
  addDays,
  dayRange,
  reviewId,
  goalProgress,
  GoalStatus,
  MS_PER_HOUR,
  RecordType,
  stalledGoals,
  startOfWeek,
  tasksCompletedIn,
  TaskStatus,
  toDateKey,
  trackedMsByGoal,
  UNASSIGNED,
  weekDays,
} from '@mountdone/shared';
import type { EntityStore, Goal, Task, WeekStart } from '@mountdone/shared';

/** Read models returned to the agent. Snake_case to match tool inputs. */

/** Largest valid JS date; open-ended range end. */
const MAX_DATE_MS = 8.64e15;
const ALL_TIME = { start: new Date(0), end: new Date(MAX_DATE_MS) };
const HOURS_DECIMALS = 2;

function hours(ms: number): number {
  return Number((ms / MS_PER_HOUR).toFixed(HOURS_DECIMALS));
}

export function taskView(task: Task, goalsById: ReadonlyMap<string, Goal>) {
  return {
    id: task.id,
    title: task.title,
    status: task.status,
    priority: task.priority,
    scheduled_date: task.scheduledDate,
    goal_id: task.goalId,
    goal: task.goalId === null ? null : (goalsById.get(task.goalId)?.title ?? null),
    estimate_minutes: task.estimateMinutes,
    notes: task.notes,
    completed_at: task.completedAt,
  };
}

async function load(store: EntityStore) {
  const [goals, tasks, milestones, entries] = await Promise.all([
    store.list(RecordType.Goal),
    store.list(RecordType.Task),
    store.list(RecordType.Milestone),
    store.list(RecordType.TimeEntry),
  ]);
  goals.sort((a, b) => a.order - b.order);
  return { goals, tasks, milestones, entries, goalsById: new Map(goals.map((g) => [g.id, g])) };
}

export async function overview(store: EntityStore, weekStart: WeekStart, now: Date) {
  const { goals, tasks, milestones, entries, goalsById } = await load(store);
  const today = toDateKey(now);
  const start = startOfWeek(today, weekStart);
  const weekMs = trackedMsByGoal(entries, tasks, dayRange(start, addDays(start, 6)), now);
  const open = tasks.filter((t) => t.status === TaskStatus.Todo);
  const running = entries.find((e) => e.endedAt === null);

  return {
    today,
    week: { start, end: addDays(start, 6) },
    running_timer: running
      ? {
          task: tasks.find((t) => t.id === running.taskId)?.title ?? null,
          started_at: running.startedAt,
        }
      : null,
    active_goals: goals
      .filter((g) => g.status === GoalStatus.Active)
      .map((g) => ({
        id: g.id,
        title: g.title,
        target_date: g.targetDate,
        progress: goalProgress(g.id, tasks, milestones),
        hours_this_week: hours(weekMs.get(g.id) ?? 0),
      })),
    today_tasks: open.filter((t) => t.scheduledDate === today).map((t) => taskView(t, goalsById)),
    overdue_tasks: open
      .filter((t) => t.scheduledDate !== null && t.scheduledDate < today)
      .map((t) => taskView(t, goalsById)),
    unscheduled_open_tasks: open.filter((t) => t.scheduledDate === null).length,
  };
}

export async function goalsView(
  store: EntityStore,
  includeInactive: boolean,
  weekStart: WeekStart,
  now: Date,
) {
  const { goals, tasks, milestones, entries } = await load(store);
  const start = startOfWeek(toDateKey(now), weekStart);
  const weekMs = trackedMsByGoal(entries, tasks, dayRange(start, addDays(start, 6)), now);
  const totalMs = trackedMsByGoal(entries, tasks, ALL_TIME, now);

  return goals
    .filter(
      (g) => includeInactive || g.status === GoalStatus.Active || g.status === GoalStatus.Paused,
    )
    .map((g) => ({
      id: g.id,
      title: g.title,
      description: g.description,
      status: g.status,
      target_date: g.targetDate,
      progress: goalProgress(g.id, tasks, milestones),
      hours_this_week: hours(weekMs.get(g.id) ?? 0),
      hours_total: hours(totalMs.get(g.id) ?? 0),
      milestones: milestones
        .filter((m) => m.goalId === g.id)
        .sort((a, b) => a.order - b.order)
        .map((m) => ({ id: m.id, title: m.title, done: m.done })),
    }));
}

export interface TaskFilter {
  goalId?: string;
  status: 'todo' | 'done' | 'all';
  from?: string;
  to?: string;
  unscheduled?: boolean;
  query?: string;
  limit: number;
}

export async function tasksView(store: EntityStore, filter: TaskFilter) {
  const { tasks, goalsById } = await load(store);
  const needle = filter.query?.toLowerCase();
  const matches = tasks.filter(
    (t) =>
      (filter.status === 'all' || t.status === filter.status) &&
      (filter.goalId === undefined || t.goalId === filter.goalId) &&
      (filter.unscheduled === undefined || (t.scheduledDate === null) === filter.unscheduled) &&
      (filter.from === undefined || (t.scheduledDate !== null && t.scheduledDate >= filter.from)) &&
      (filter.to === undefined || (t.scheduledDate !== null && t.scheduledDate <= filter.to)) &&
      (needle === undefined || `${t.title}\n${t.notes}`.toLowerCase().includes(needle)),
  );
  matches.sort(
    (a, b) =>
      (a.scheduledDate ?? '9999').localeCompare(b.scheduledDate ?? '9999') || a.order - b.order,
  );
  return {
    total: matches.length,
    tasks: matches.slice(0, filter.limit).map((t) => taskView(t, goalsById)),
  };
}

export async function weekView(store: EntityStore, weekStartKey: string, now: Date) {
  const { goals, tasks, entries, goalsById } = await load(store);
  const range = dayRange(weekStartKey, addDays(weekStartKey, 6));
  const msByGoal = trackedMsByGoal(entries, tasks, range, now);
  const completed = tasksCompletedIn(tasks, range);
  const review = await store.get(RecordType.WeeklyReview, reviewId(weekStartKey));

  return {
    week_start: weekStartKey,
    days: weekDays(weekStartKey).map((day) => ({
      date: day,
      tasks: tasks.filter((t) => t.scheduledDate === day).map((t) => taskView(t, goalsById)),
    })),
    hours_by_goal: [...msByGoal].map(([goalId, ms]) => ({
      goal_id: goalId === UNASSIGNED ? null : goalId,
      goal: goalId === UNASSIGNED ? 'No goal' : (goalsById.get(goalId)?.title ?? 'Deleted goal'),
      hours: hours(ms),
    })),
    completed_tasks: completed.map((t) => taskView(t, goalsById)),
    stalled_goals: stalledGoals(goals, msByGoal, completed).map((g) => ({
      id: g.id,
      title: g.title,
    })),
    review:
      review === undefined || review.deletedAt !== null
        ? null
        : { reflection: review.reflection, next_week_focus: review.nextWeekFocus },
  };
}
