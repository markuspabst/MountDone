import { Link } from 'react-router';
import { formatClock } from '@mountdone/shared';
import { useNow, useTasks, useTimeEntries } from '../../app/queries.ts';

const TICK_MS = 1000;

/** Shows the running timer anywhere in the app. */
export function TimerChip() {
  const entries = useTimeEntries();
  const tasks = useTasks();
  const now = useNow(TICK_MS);
  const running = entries.find((e) => e.endedAt === null);
  if (running === undefined) {
    return null;
  }
  const task = tasks.find((t) => t.id === running.taskId);
  return (
    <Link className="timer-chip" to={task ? `/focus/${task.id}` : '/focus'}>
      ⏱ {formatClock(now.getTime() - Date.parse(running.startedAt))}
      <span
        className="small"
        style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
      >
        {task?.title}
      </span>
    </Link>
  );
}
