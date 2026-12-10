import { Dexie } from 'dexie';
import type { Table } from 'dexie';
import { RecordType } from '@mountdone/shared';
import type { Goal, Milestone, Task, TimeEntry, WeeklyReview } from '@mountdone/shared';

/** A local change not yet acknowledged by the sync server. */
export interface OutboxEntry {
  type: RecordType;
  id: string;
  /** `updatedAt` of the record when queued; used to avoid acknowledging a newer local edit. */
  updatedAt: string;
}

export interface MetaEntry {
  key: string;
  value: unknown;
}

export const DEFAULT_DB_NAME = 'mountdone';

export class MountDoneDb extends Dexie {
  declare goals: Table<Goal, string>;
  declare milestones: Table<Milestone, string>;
  declare tasks: Table<Task, string>;
  declare timeEntries: Table<TimeEntry, string>;
  declare weeklyReviews: Table<WeeklyReview, string>;
  declare outbox: Table<OutboxEntry, [string, string]>;
  declare meta: Table<MetaEntry, string>;

  constructor(name: string = DEFAULT_DB_NAME) {
    super(name);
    this.version(1).stores({
      goals: 'id',
      milestones: 'id, goalId',
      tasks: 'id, goalId, scheduledDate',
      timeEntries: 'id, taskId, startedAt',
      weeklyReviews: 'id, weekStart',
      outbox: '[type+id]',
      meta: 'key',
    });
  }
}

export const TABLE_BY_TYPE = {
  [RecordType.Goal]: 'goals',
  [RecordType.Milestone]: 'milestones',
  [RecordType.Task]: 'tasks',
  [RecordType.TimeEntry]: 'timeEntries',
  [RecordType.WeeklyReview]: 'weeklyReviews',
} as const satisfies Record<RecordType, keyof MountDoneDb>;
