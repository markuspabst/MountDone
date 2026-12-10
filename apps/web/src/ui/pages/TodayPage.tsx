import { useState } from 'react';
import type { FormEvent } from 'react';
import {
  createTask,
  dayRange,
  formatDuration,
  TaskStatus,
  toDateKey,
  trackedMsByGoal,
  UNASSIGNED,
} from '@mountdone/shared';
import { useGoals, useNow, useTasks, useTimeEntries } from '../../app/queries.ts';
import { store } from '../../app/services.ts';
import { TaskRow } from '../components/TaskRow.tsx';
import { byPriorityThenOrder } from '../taskOrder.ts';

const MINUTE_MS = 60_000;

export function TodayPage() {
  const now = useNow(MINUTE_MS);
  const today = toDateKey(now);
  const goals = useGoals();
  const tasks = useTasks();
  const entries = useTimeEntries();
  const goalsById = new Map(goals.map((g) => [g.id, g]));

  const overdue = tasks
    .filter(
      (t) => t.status === TaskStatus.Todo && t.scheduledDate !== null && t.scheduledDate < today,
    )
    .sort(byPriorityThenOrder);
  const planned = tasks
    .filter((t) => t.status === TaskStatus.Todo && t.scheduledDate === today)
    .sort(byPriorityThenOrder);
  const doneToday = tasks.filter(
    (t) => t.completedAt !== null && toDateKey(new Date(t.completedAt)) === today,
  );
  const tracked = trackedMsByGoal(entries, tasks, dayRange(today, today), now);
  const totalTracked = [...tracked.values()].reduce((sum, ms) => sum + ms, 0);

  return (
    <>
      <h1>Today</h1>
      <p className="subtitle">
        {now.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })} ·{' '}
        {planned.length} open · {doneToday.length} done · {formatDuration(totalTracked)} tracked
      </p>

      <QuickAdd today={today} />

      {overdue.length > 0 && (
        <>
          <h2>Overdue</h2>
          <div className="stack">
            {overdue.map((t) => (
              <TaskRow
                key={t.id}
                task={t}
                goal={t.goalId ? goalsById.get(t.goalId) : undefined}
                overdue
              />
            ))}
          </div>
        </>
      )}

      <h2>Planned for today</h2>
      <div className="stack">
        {planned.map((t) => (
          <TaskRow key={t.id} task={t} goal={t.goalId ? goalsById.get(t.goalId) : undefined} />
        ))}
        {planned.length === 0 && (
          <p className="muted">
            Nothing planned. Add a task above or pull some in from the Week planner.
          </p>
        )}
      </div>

      {doneToday.length > 0 && (
        <>
          <h2>Done today</h2>
          <div className="stack">
            {doneToday.map((t) => (
              <TaskRow key={t.id} task={t} goal={t.goalId ? goalsById.get(t.goalId) : undefined} />
            ))}
          </div>
        </>
      )}

      {tracked.size > 0 && (
        <>
          <h2>Goal time today</h2>
          <div className="row">
            {[...tracked].map(([goalId, ms]) => {
              const goal = goalsById.get(goalId);
              return (
                <span key={goalId} className="badge row">
                  <span className="dot" style={{ background: goal?.color ?? 'var(--muted)' }} />
                  {goalId === UNASSIGNED ? 'No goal' : (goal?.title ?? 'Deleted goal')} ·{' '}
                  {formatDuration(ms)}
                </span>
              );
            })}
          </div>
        </>
      )}
    </>
  );
}

function QuickAdd({ today }: { today: string }) {
  const goals = useGoals();
  const [title, setTitle] = useState('');
  const [goalId, setGoalId] = useState('');

  async function submit(event: FormEvent) {
    event.preventDefault();
    const trimmed = title.trim();
    if (trimmed === '') {
      return;
    }
    await createTask(store, {
      title: trimmed,
      goalId: goalId === '' ? null : goalId,
      scheduledDate: today,
    });
    setTitle('');
  }

  return (
    <form className="row" onSubmit={(e) => void submit(e)}>
      <input
        className="input"
        style={{ flex: 1 }}
        placeholder="Add a task for today and press Enter"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        aria-label="New task for today"
      />
      <select
        className="select"
        value={goalId}
        onChange={(e) => setGoalId(e.target.value)}
        aria-label="Goal"
      >
        <option value="">No goal</option>
        {goals.map((g) => (
          <option key={g.id} value={g.id}>
            {g.title}
          </option>
        ))}
      </select>
      <button className="btn primary" type="submit">
        Add
      </button>
    </form>
  );
}
