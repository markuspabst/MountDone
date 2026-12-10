import { newId } from './ids.ts';
import { GoalStatus, Priority, RecordType, TaskStatus } from './schemas.ts';
import type {
  EntityOf,
  Goal,
  Milestone,
  SyncChange,
  Task,
  TimeEntry,
  WeeklyReview,
} from './schemas.ts';

/**
 * Persistence port used by the commands below. Implemented by the web app's IndexedDB store
 * and by the MCP server's remote store.
 */
export interface EntityStore {
  get<T extends RecordType>(type: T, id: string): Promise<EntityOf<T> | undefined>;
  /** All records of a type, excluding tombstones. */
  list<T extends RecordType>(type: T): Promise<EntityOf<T>[]>;
  save(changes: readonly SyncChange[]): Promise<void>;
}

/** Mutations on the data set. All timestamps are UTC; `now` is injectable for tests. */

const GOAL_COLORS = [
  '#3b5bdb',
  '#0ca678',
  '#f08c00',
  '#e64980',
  '#7048e8',
  '#1098ad',
  '#d6336c',
  '#5c940d',
];

function stamp(now: Date): string {
  return now.toISOString();
}

/**
 * `updatedAt` for an edit of an existing record: `now`, but always after the record's previous
 * `updatedAt`. Keeps last-write-wins correct for rapid successive edits and for devices whose
 * clock is behind the device that wrote the previous version.
 */
function touch(now: Date, previous: { updatedAt: string }): string {
  return new Date(Math.max(now.getTime(), Date.parse(previous.updatedAt) + 1)).toISOString();
}

function base(now: Date): { id: string; createdAt: string; updatedAt: string; deletedAt: null } {
  const at = stamp(now);
  return { id: newId(now.getTime()), createdAt: at, updatedAt: at, deletedAt: null };
}

async function required<T>(value: Promise<T | undefined>, what: string): Promise<T> {
  const result = await value;
  if (result === undefined) {
    throw new Error(`${what} not found`);
  }
  return result;
}

export type GoalInput = Pick<Goal, 'title'> &
  Partial<Pick<Goal, 'description' | 'targetDate' | 'color'>>;

export async function createGoal(
  store: EntityStore,
  input: GoalInput,
  now = new Date(),
): Promise<Goal> {
  const existing = await store.list(RecordType.Goal);
  const goal: Goal = {
    ...base(now),
    title: input.title,
    description: input.description ?? '',
    status: GoalStatus.Active,
    targetDate: input.targetDate ?? null,
    color: input.color ?? GOAL_COLORS[existing.length % GOAL_COLORS.length]!,
    order: existing.length,
  };
  await store.save([{ type: RecordType.Goal, record: goal }]);
  return goal;
}

export async function updateGoal(
  store: EntityStore,
  id: string,
  patch: Partial<Omit<Goal, 'id' | 'createdAt' | 'updatedAt' | 'deletedAt'>>,
  now = new Date(),
): Promise<void> {
  const goal = await required(store.get(RecordType.Goal, id), 'Goal');
  await store.save([
    { type: RecordType.Goal, record: { ...goal, ...patch, updatedAt: touch(now, goal) } },
  ]);
}

/** Deletes the goal and its milestones; its tasks are kept and unlinked. */
export async function deleteGoal(store: EntityStore, id: string, now = new Date()): Promise<void> {
  const at = stamp(now);
  const goal = await required(store.get(RecordType.Goal, id), 'Goal');
  const milestones = (await store.list(RecordType.Milestone)).filter((m) => m.goalId === id);
  const tasks = (await store.list(RecordType.Task)).filter((t) => t.goalId === id);

  const changes: SyncChange[] = [
    { type: RecordType.Goal, record: { ...goal, deletedAt: at, updatedAt: touch(now, goal) } },
    ...milestones.map((m): SyncChange => ({
      type: RecordType.Milestone,
      record: { ...m, deletedAt: at, updatedAt: touch(now, m) },
    })),
    ...tasks.map((t): SyncChange => ({
      type: RecordType.Task,
      record: { ...t, goalId: null, updatedAt: touch(now, t) },
    })),
  ];
  await store.save(changes);
}

export async function addMilestone(
  store: EntityStore,
  goalId: string,
  title: string,
  now = new Date(),
): Promise<void> {
  const siblings = (await store.list(RecordType.Milestone)).filter((m) => m.goalId === goalId);
  const milestone: Milestone = { ...base(now), goalId, title, done: false, order: siblings.length };
  await store.save([{ type: RecordType.Milestone, record: milestone }]);
}

export async function updateMilestone(
  store: EntityStore,
  id: string,
  patch: Partial<Pick<Milestone, 'title' | 'done'>>,
  now = new Date(),
): Promise<void> {
  const milestone = await required(store.get(RecordType.Milestone, id), 'Milestone');
  await store.save([
    {
      type: RecordType.Milestone,
      record: { ...milestone, ...patch, updatedAt: touch(now, milestone) },
    },
  ]);
}

export async function deleteMilestone(
  store: EntityStore,
  id: string,
  now = new Date(),
): Promise<void> {
  const milestone = await required(store.get(RecordType.Milestone, id), 'Milestone');
  const at = stamp(now);
  await store.save([
    {
      type: RecordType.Milestone,
      record: { ...milestone, deletedAt: at, updatedAt: touch(now, milestone) },
    },
  ]);
}

export type TaskInput = Pick<Task, 'title'> &
  Partial<Pick<Task, 'notes' | 'goalId' | 'priority' | 'scheduledDate' | 'estimateMinutes'>>;

export async function createTask(
  store: EntityStore,
  input: TaskInput,
  now = new Date(),
): Promise<Task> {
  const tasks = await store.list(RecordType.Task);
  const task: Task = {
    ...base(now),
    title: input.title,
    notes: input.notes ?? '',
    goalId: input.goalId ?? null,
    status: TaskStatus.Todo,
    priority: input.priority ?? Priority.Normal,
    scheduledDate: input.scheduledDate ?? null,
    estimateMinutes: input.estimateMinutes ?? null,
    order: nextOrder(tasks, input.scheduledDate ?? null),
    completedAt: null,
  };
  await store.save([{ type: RecordType.Task, record: task }]);
  return task;
}

function nextOrder(tasks: readonly Task[], scheduledDate: string | null): number {
  const sameDay = tasks.filter((t) => t.scheduledDate === scheduledDate);
  return sameDay.reduce((max, t) => Math.max(max, t.order + 1), 0);
}

export type TaskPatch = Partial<
  Pick<
    Task,
    'title' | 'notes' | 'goalId' | 'priority' | 'scheduledDate' | 'estimateMinutes' | 'order'
  >
>;

export async function updateTask(
  store: EntityStore,
  id: string,
  patch: TaskPatch,
  now = new Date(),
): Promise<void> {
  const task = await required(store.get(RecordType.Task, id), 'Task');
  await store.save([
    { type: RecordType.Task, record: { ...task, ...patch, updatedAt: touch(now, task) } },
  ]);
}

/** Moves a task to a day (or the backlog with null), placed before `beforeTaskId` or at the end. */
export async function moveTask(
  store: EntityStore,
  id: string,
  scheduledDate: string | null,
  beforeTaskId: string | null,
  now = new Date(),
): Promise<void> {
  const column = (await store.list(RecordType.Task))
    .filter((t) => t.scheduledDate === scheduledDate && t.id !== id)
    .sort((a, b) => a.order - b.order);

  const index = beforeTaskId === null ? -1 : column.findIndex((t) => t.id === beforeTaskId);
  let order: number;
  if (index === -1) {
    order = (column.at(-1)?.order ?? -1) + 1;
  } else {
    const previous = column[index - 1]?.order ?? column[index]!.order - 1;
    order = (previous + column[index]!.order) / 2;
  }
  await updateTask(store, id, { scheduledDate, order }, now);
}

export async function setTaskDone(
  store: EntityStore,
  id: string,
  done: boolean,
  now = new Date(),
): Promise<void> {
  const task = await required(store.get(RecordType.Task, id), 'Task');
  const record: Task = {
    ...task,
    status: done ? TaskStatus.Done : TaskStatus.Todo,
    completedAt: done ? stamp(now) : null,
    updatedAt: touch(now, task),
  };
  const changes: SyncChange[] = [{ type: RecordType.Task, record }];
  if (done) {
    changes.push(...(await stopRunningChanges(store, now, id)));
  }
  await store.save(changes);
}

export async function deleteTask(store: EntityStore, id: string, now = new Date()): Promise<void> {
  const task = await required(store.get(RecordType.Task, id), 'Task');
  const at = stamp(now);
  const changes: SyncChange[] = [
    { type: RecordType.Task, record: { ...task, deletedAt: at, updatedAt: touch(now, task) } },
    ...(await stopRunningChanges(store, now, id)),
  ];
  await store.save(changes);
}

export async function runningEntry(store: EntityStore): Promise<TimeEntry | undefined> {
  return (await store.list(RecordType.TimeEntry)).find((e) => e.endedAt === null);
}

/** Changes that stop running timers, optionally only the one for `taskId`. */
async function stopRunningChanges(
  store: EntityStore,
  now: Date,
  taskId?: string,
): Promise<SyncChange[]> {
  const running = (await store.list(RecordType.TimeEntry)).filter(
    (e) => e.endedAt === null && (taskId === undefined || e.taskId === taskId),
  );
  return running.map((e) => ({
    type: RecordType.TimeEntry,
    record: { ...e, endedAt: stamp(now), updatedAt: touch(now, e) },
  }));
}

/** Starts a timer for a task; any other running timer is stopped first (one timer at a time). */
export async function startTimer(
  store: EntityStore,
  taskId: string,
  now = new Date(),
): Promise<void> {
  const entry: TimeEntry = {
    ...base(now),
    taskId,
    goalId: null,
    startedAt: stamp(now),
    endedAt: null,
  };
  await store.save([
    ...(await stopRunningChanges(store, now)),
    { type: RecordType.TimeEntry, record: entry },
  ]);
}

export async function stopTimer(store: EntityStore, now = new Date()): Promise<void> {
  const changes = await stopRunningChanges(store, now);
  if (changes.length > 0) {
    await store.save(changes);
  }
}

export async function deleteTimeEntry(
  store: EntityStore,
  id: string,
  now = new Date(),
): Promise<void> {
  const entry = await required(store.get(RecordType.TimeEntry, id), 'Time entry');
  const at = stamp(now);
  await store.save([
    {
      type: RecordType.TimeEntry,
      record: { ...entry, deletedAt: at, updatedAt: touch(now, entry) },
    },
  ]);
}

/** Id is derived from the week so two devices editing the same week converge on one record. */
export function reviewId(weekStart: string): string {
  return `review-${weekStart}`;
}

export async function saveReview(
  store: EntityStore,
  weekStart: string,
  content: Pick<WeeklyReview, 'reflection' | 'nextWeekFocus'>,
  now = new Date(),
): Promise<void> {
  const id = reviewId(weekStart);
  const existing = await store.get(RecordType.WeeklyReview, id);
  const at = stamp(now);
  const record: WeeklyReview = {
    id,
    createdAt: existing?.createdAt ?? at,
    updatedAt: existing === undefined ? at : touch(now, existing),
    deletedAt: null,
    weekStart,
    ...content,
  };
  await store.save([{ type: RecordType.WeeklyReview, record }]);
}
