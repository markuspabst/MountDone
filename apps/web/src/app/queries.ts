import { useEffect, useState, useSyncExternalStore } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { RecordType, reviewId } from '@mountdone/shared';
import type { Goal, Milestone, Task, TimeEntry, WeeklyReview } from '@mountdone/shared';
import { store, syncEngine } from './services.ts';
import type { SyncStatus } from './syncEngine.ts';
import { DEFAULT_SETTINGS, loadSettings } from './settings.ts';
import type { Settings } from './settings.ts';

/** Reactive read hooks for the UI. Results update when the local database changes. */

const EMPTY: never[] = [];

export function useGoals(): Goal[] {
  return useLiveQuery(() => store.list(RecordType.Goal), [], EMPTY).toSorted(
    (a, b) => a.order - b.order,
  );
}

export function useTasks(): Task[] {
  return useLiveQuery(() => store.list(RecordType.Task), [], EMPTY);
}

/** null while loading, undefined when the task does not exist. */
export function useTask(id: string | null): Task | undefined | null {
  return useLiveQuery(
    async () => (id === null ? undefined : await store.get(RecordType.Task, id)),
    [id],
    null,
  );
}

export function useMilestones(): Milestone[] {
  return useLiveQuery(() => store.list(RecordType.Milestone), [], EMPTY);
}

export function useTimeEntries(): TimeEntry[] {
  return useLiveQuery(() => store.list(RecordType.TimeEntry), [], EMPTY);
}

export function useReview(weekStart: string): WeeklyReview | undefined | null {
  // null while loading, undefined when no review exists.
  return useLiveQuery(
    () => store.get(RecordType.WeeklyReview, reviewId(weekStart)),
    [weekStart],
    null,
  );
}

export function useSettings(): Settings {
  return useLiveQuery(() => loadSettings(store), [], DEFAULT_SETTINGS);
}

export function usePendingCount(): number {
  return useLiveQuery(() => store.pendingCount(), [], 0);
}

export function useSyncStatus(): SyncStatus {
  return useSyncExternalStore(syncEngine.subscribe, syncEngine.getStatus);
}

/** Current time, refreshed every `intervalMs`, for live timers. */
export function useNow(intervalMs: number): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}
