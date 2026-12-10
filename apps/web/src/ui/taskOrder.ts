import { Priority } from '@mountdone/shared';
import type { Task } from '@mountdone/shared';

const PRIORITY_RANK: Record<Priority, number> = {
  [Priority.High]: 0,
  [Priority.Normal]: 1,
  [Priority.Low]: 2,
};

/** Display order inside a list: priority first, then manual order. */
export function byPriorityThenOrder(a: Task, b: Task): number {
  return PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || a.order - b.order;
}
