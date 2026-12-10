import { z } from 'zod';

/** UTC timestamp as produced by `Date.prototype.toISOString()`, e.g. `2026-12-10T08:00:00.000Z`. */
export const Timestamp = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

/** Calendar day without time or zone, e.g. `2026-12-10`. Interpreted in the user's local zone. */
export const DateKey = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const MAX_ID_LENGTH = 64;
const MAX_TITLE_LENGTH = 500;
const MAX_TEXT_LENGTH = 20_000;

const Id = z.string().min(1).max(MAX_ID_LENGTH);
const Title = z.string().min(1).max(MAX_TITLE_LENGTH);
const Text = z.string().max(MAX_TEXT_LENGTH);

const EntityBase = {
  id: Id,
  createdAt: Timestamp,
  updatedAt: Timestamp,
  /** Tombstone: set instead of deleting so deletions sync. */
  deletedAt: Timestamp.nullable(),
};

export const GoalStatus = {
  Active: 'active',
  Paused: 'paused',
  Done: 'done',
  Archived: 'archived',
} as const;
export type GoalStatus = (typeof GoalStatus)[keyof typeof GoalStatus];

export const TaskStatus = { Todo: 'todo', Done: 'done' } as const;
export type TaskStatus = (typeof TaskStatus)[keyof typeof TaskStatus];

export const Priority = { High: 'high', Normal: 'normal', Low: 'low' } as const;
export type Priority = (typeof Priority)[keyof typeof Priority];

export const GoalSchema = z.object({
  ...EntityBase,
  title: Title,
  description: Text,
  status: z.enum(GoalStatus),
  targetDate: DateKey.nullable(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  order: z.number(),
});
export type Goal = z.infer<typeof GoalSchema>;

export const MilestoneSchema = z.object({
  ...EntityBase,
  goalId: Id,
  title: Title,
  done: z.boolean(),
  order: z.number(),
});
export type Milestone = z.infer<typeof MilestoneSchema>;

export const TaskSchema = z.object({
  ...EntityBase,
  title: Title,
  notes: Text,
  goalId: Id.nullable(),
  status: z.enum(TaskStatus),
  priority: z.enum(Priority),
  scheduledDate: DateKey.nullable(),
  estimateMinutes: z.number().int().positive().nullable(),
  order: z.number(),
  completedAt: Timestamp.nullable(),
});
export type Task = z.infer<typeof TaskSchema>;

export const TimeEntrySchema = z.object({
  ...EntityBase,
  taskId: Id.nullable(),
  goalId: Id.nullable(),
  startedAt: Timestamp,
  /** Null while the timer is running. */
  endedAt: Timestamp.nullable(),
});
export type TimeEntry = z.infer<typeof TimeEntrySchema>;

export const WeeklyReviewSchema = z.object({
  ...EntityBase,
  weekStart: DateKey,
  reflection: Text,
  nextWeekFocus: z.array(Id).max(100),
});
export type WeeklyReview = z.infer<typeof WeeklyReviewSchema>;

export const RecordType = {
  Goal: 'goal',
  Milestone: 'milestone',
  Task: 'task',
  TimeEntry: 'timeEntry',
  WeeklyReview: 'weeklyReview',
} as const;
export type RecordType = (typeof RecordType)[keyof typeof RecordType];

export const SyncChangeSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal(RecordType.Goal), record: GoalSchema }),
  z.object({ type: z.literal(RecordType.Milestone), record: MilestoneSchema }),
  z.object({ type: z.literal(RecordType.Task), record: TaskSchema }),
  z.object({ type: z.literal(RecordType.TimeEntry), record: TimeEntrySchema }),
  z.object({ type: z.literal(RecordType.WeeklyReview), record: WeeklyReviewSchema }),
]);
export type SyncChange = z.infer<typeof SyncChangeSchema>;
export type AnyEntity = SyncChange['record'];
/** Maps each record type to its entity type. */
export type EntityOf<T extends RecordType> = Extract<SyncChange, { type: T }>['record'];

export const MAX_SYNC_BATCH = 500;

export const SyncRequestSchema = z.object({
  /** Highest server revision the client has already applied; 0 for a full pull. */
  since: z.number().int().nonnegative(),
  changes: z.array(SyncChangeSchema).max(MAX_SYNC_BATCH),
});
export type SyncRequest = z.infer<typeof SyncRequestSchema>;

export const SyncResponseSchema = z.object({
  changes: z.array(SyncChangeSchema),
  cursor: z.number().int().nonnegative(),
  /** True when more changes are waiting beyond this page. */
  hasMore: z.boolean(),
});
export type SyncResponse = z.infer<typeof SyncResponseSchema>;

export const CredentialsSchema = z.object({
  username: z
    .string()
    .min(3)
    .max(64)
    .regex(/^[a-zA-Z0-9_.-]+$/),
  password: z.string().min(8).max(256),
});
export type Credentials = z.infer<typeof CredentialsSchema>;

export const AuthConfigSchema = z.object({ allowRegistration: z.boolean() });
export type AuthConfig = z.infer<typeof AuthConfigSchema>;

export const SessionResponseSchema = z.object({ token: z.string(), username: z.string() });
export type SessionResponse = z.infer<typeof SessionResponseSchema>;

/** Long-lived token for agents (e.g. the MCP server). Can sync, cannot manage tokens. */
export const ApiTokenSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  createdAt: Timestamp,
  lastUsedAt: Timestamp.nullable(),
});
export type ApiToken = z.infer<typeof ApiTokenSchema>;

export const CreateApiTokenRequestSchema = z.object({ name: z.string().trim().min(1).max(100) });

export const CreatedApiTokenSchema = ApiTokenSchema.extend({
  /** Plain token; returned only once at creation. */
  token: z.string(),
});
export type CreatedApiToken = z.infer<typeof CreatedApiTokenSchema>;
