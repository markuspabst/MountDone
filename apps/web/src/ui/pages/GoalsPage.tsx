import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  addDays,
  createGoal,
  dayRange,
  formatDuration,
  goalProgress,
  GoalStatus,
  startOfWeek,
  toDateKey,
  trackedMsByGoal,
} from '@mountdone/shared';
import type { Goal } from '@mountdone/shared';
import {
  useGoals,
  useMilestones,
  useSettings,
  useTasks,
  useTimeEntries,
} from '../../app/queries.ts';
import { store } from '../../app/services.ts';

/** Largest valid JS date; used as an open-ended range end. */
const MAX_DATE_MS = 8.64e15;
const ALL_TIME = { start: new Date(0), end: new Date(MAX_DATE_MS) };

export function GoalsPage() {
  const goals = useGoals();
  const tasks = useTasks();
  const milestones = useMilestones();
  const entries = useTimeEntries();
  const settings = useSettings();
  const [params, setParams] = useSearchParams();
  const [showArchived, setShowArchived] = useState(false);

  const now = new Date();
  const weekStart = startOfWeek(toDateKey(now), settings.weekStart);
  const weekMs = trackedMsByGoal(entries, tasks, dayRange(weekStart, addDays(weekStart, 6)), now);
  const totalMs = trackedMsByGoal(entries, tasks, ALL_TIME, now);
  const visible = goals.filter(
    (g) => showArchived || (g.status !== GoalStatus.Archived && g.status !== GoalStatus.Done),
  );

  return (
    <>
      <div className="row">
        <h1>Goals</h1>
        <span className="spacer" />
        <label className="row small muted">
          <input
            type="checkbox"
            checked={showArchived}
            onChange={(e) => setShowArchived(e.target.checked)}
          />
          Show done & archived
        </label>
      </div>
      <p className="subtitle">
        Long-term outcomes. Link tasks and time to them to see effort add up.
      </p>

      <NewGoalForm autoFocus={params.get('new') === '1'} onCreated={() => setParams({})} />

      <div className="grid-2" style={{ marginTop: 16 }}>
        {visible.map((goal) => (
          <GoalCard
            key={goal.id}
            goal={goal}
            progress={goalProgress(goal.id, tasks, milestones)}
            weekMs={weekMs.get(goal.id) ?? 0}
            totalMs={totalMs.get(goal.id) ?? 0}
          />
        ))}
        {visible.length === 0 && (
          <p className="muted">No goals yet. What do you want to achieve this quarter?</p>
        )}
      </div>
    </>
  );
}

function GoalCard({
  goal,
  progress,
  weekMs,
  totalMs,
}: {
  goal: Goal;
  progress: ReturnType<typeof goalProgress>;
  weekMs: number;
  totalMs: number;
}) {
  const percent =
    progress.tasksTotal === 0 ? 0 : Math.round((progress.tasksDone / progress.tasksTotal) * 100);
  return (
    <Link
      to={`/goals/${goal.id}`}
      className="card stack"
      style={{ textDecoration: 'none', color: 'inherit' }}
    >
      <div className="row">
        <span className="dot" style={{ background: goal.color }} />
        <strong>{goal.title}</strong>
        <span className="spacer" />
        {goal.status !== GoalStatus.Active && <span className="badge">{goal.status}</span>}
        {goal.targetDate && <span className="badge">due {goal.targetDate}</span>}
      </div>
      <div className="progress" aria-label={`${percent}% of tasks done`}>
        <div style={{ width: `${percent}%`, background: goal.color }} />
      </div>
      <div className="row small muted">
        <span>
          {progress.tasksDone}/{progress.tasksTotal} tasks
        </span>
        {progress.milestonesTotal > 0 && (
          <span>
            · {progress.milestonesDone}/{progress.milestonesTotal} milestones
          </span>
        )}
        <span className="spacer" />
        <span>
          {formatDuration(weekMs)} this week · {formatDuration(totalMs)} total
        </span>
      </div>
    </Link>
  );
}

function NewGoalForm({ autoFocus, onCreated }: { autoFocus: boolean; onCreated: () => void }) {
  const [title, setTitle] = useState('');
  const [targetDate, setTargetDate] = useState('');

  async function submit(event: FormEvent) {
    event.preventDefault();
    const trimmed = title.trim();
    if (trimmed === '') {
      return;
    }
    await createGoal(store, { title: trimmed, targetDate: targetDate === '' ? null : targetDate });
    setTitle('');
    setTargetDate('');
    onCreated();
  }

  return (
    <form className="row" onSubmit={(e) => void submit(e)}>
      <input
        className="input"
        style={{ flex: 1 }}
        autoFocus={autoFocus}
        placeholder="New goal, e.g. “Launch the customer portal”"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        aria-label="New goal"
        maxLength={500}
      />
      <input
        className="input"
        type="date"
        value={targetDate}
        onChange={(e) => setTargetDate(e.target.value)}
        aria-label="Target date"
      />
      <button className="btn primary" type="submit">
        Add goal
      </button>
    </form>
  );
}
