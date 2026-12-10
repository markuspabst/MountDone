import { useCallback, useEffect } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import {
  formatClock,
  formatDuration,
  setTaskDone,
  startTimer,
  stopTimer,
  TaskStatus,
  toDateKey,
} from '@mountdone/shared';
import type { Task } from '@mountdone/shared';
import { useGoals, useNow, useTasks, useTimeEntries } from '../../app/queries.ts';
import { store } from '../../app/services.ts';
import { byPriorityThenOrder } from '../taskOrder.ts';

const TICK_MS = 1000;

/** Open tasks due today or earlier, most important first. */
function dueTasks(tasks: readonly Task[], today: string): Task[] {
  return tasks
    .filter(
      (t) => t.status === TaskStatus.Todo && t.scheduledDate !== null && t.scheduledDate <= today,
    )
    .sort(byPriorityThenOrder);
}

export function FocusPage() {
  const { taskId } = useParams();
  const navigate = useNavigate();
  const now = useNow(TICK_MS);
  const tasks = useTasks();
  const goals = useGoals();
  const entries = useTimeEntries();

  const running = entries.find((e) => e.endedAt === null);
  const queue = dueTasks(tasks, toDateKey(now));
  const currentId = taskId ?? running?.taskId ?? queue[0]?.id;
  const task = tasks.find((t) => t.id === currentId);
  const goal = goals.find((g) => g.id === task?.goalId);
  const isRunning = running !== undefined && running.taskId === task?.id;
  const sessionMs = isRunning ? now.getTime() - Date.parse(running.startedAt) : 0;
  const totalMs = entries
    .filter((e) => e.taskId === task?.id)
    .reduce(
      (sum, e) =>
        sum + ((e.endedAt ? Date.parse(e.endedAt) : now.getTime()) - Date.parse(e.startedAt)),
      0,
    );
  const next = queue.filter((t) => t.id !== task?.id);
  const followingId = next[0]?.id;

  const completeAndAdvance = useCallback(
    async (done: Task) => {
      await setTaskDone(store, done.id, true);
      void navigate(followingId ? `/focus/${followingId}` : '/focus');
    },
    [followingId, navigate],
  );

  useEffect(() => {
    if (task === undefined) {
      return;
    }
    const current = task;
    function onKey(event: KeyboardEvent) {
      if (
        event.target instanceof HTMLElement &&
        ['INPUT', 'TEXTAREA'].includes(event.target.tagName)
      ) {
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault();
        void completeAndAdvance(current);
      } else if (event.key === ' ' && document.querySelector('[role="dialog"]') === null) {
        event.preventDefault();
        void (isRunning ? stopTimer(store) : startTimer(store, current.id));
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [task, isRunning, completeAndAdvance]);

  if (task === undefined) {
    return (
      <div className="focus">
        <div className="focus-title">Nothing to focus on</div>
        <p className="muted">
          Plan tasks for today on the <Link to="/">Today</Link> page or in the{' '}
          <Link to="/week">Week planner</Link>.
        </p>
      </div>
    );
  }

  return (
    <div className="focus">
      {goal && (
        <span className="badge row">
          <span className="dot" style={{ background: goal.color }} />
          {goal.title}
        </span>
      )}
      <div className="focus-title">{task.title}</div>
      {task.notes && (
        <p className="muted" style={{ maxWidth: 640, whiteSpace: 'pre-wrap' }}>
          {task.notes}
        </p>
      )}
      <div className="clock" aria-live="off">
        {formatClock(sessionMs)}
      </div>
      <p className="muted small">
        Total on this task: {formatDuration(totalMs)}
        {task.estimateMinutes !== null && ` of ${task.estimateMinutes}m estimated`}
      </p>
      <div className="row">
        {isRunning ? (
          <button className="btn" onClick={() => void stopTimer(store)}>
            ❚❚ Pause <kbd>Space</kbd>
          </button>
        ) : (
          <button className="btn primary" onClick={() => void startTimer(store, task.id)}>
            ▶ Start <kbd>Space</kbd>
          </button>
        )}
        {task.status === TaskStatus.Todo && (
          <button className="btn" onClick={() => void completeAndAdvance(task)}>
            ✓ Complete <kbd>⌘↵</kbd>
          </button>
        )}
      </div>
      {next.length > 0 && (
        <p className="muted small">
          Up next: <Link to={`/focus/${next[0]!.id}`}>{next[0]!.title}</Link>
          {next.length > 1 && ` and ${next.length - 1} more`}
        </p>
      )}
    </div>
  );
}
