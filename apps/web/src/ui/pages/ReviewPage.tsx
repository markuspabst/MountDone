import { useState } from 'react';
import {
  addDays,
  dayRange,
  formatDuration,
  fromDateKey,
  GoalStatus,
  saveReview,
  stalledGoals,
  startOfWeek,
  tasksCompletedIn,
  toDateKey,
  trackedMsByGoal,
  UNASSIGNED,
} from '@mountdone/shared';
import type { Goal, WeeklyReview } from '@mountdone/shared';
import { useGoals, useReview, useSettings, useTasks, useTimeEntries } from '../../app/queries.ts';
import { store } from '../../app/services.ts';

const UNASSIGNED_COLOR = '#adb5bd';

export function ReviewPage() {
  const settings = useSettings();
  const goals = useGoals();
  const tasks = useTasks();
  const entries = useTimeEntries();
  const [selectedWeek, setSelectedWeek] = useState<string | null>(null);
  const now = new Date();
  const weekStart = selectedWeek ?? startOfWeek(toDateKey(now), settings.weekStart);
  const range = dayRange(weekStart, addDays(weekStart, 6));
  const review = useReview(weekStart);

  const msByGoal = trackedMsByGoal(entries, tasks, range, now);
  const totalMs = [...msByGoal.values()].reduce((sum, ms) => sum + ms, 0);
  const maxMs = Math.max(...msByGoal.values(), 1);
  const completed = tasksCompletedIn(tasks, range);
  const stalled = stalledGoals(goals, msByGoal, completed);
  const goalsById = new Map(goals.map((g) => [g.id, g]));
  const rows = [...msByGoal].sort((a, b) => b[1] - a[1]);

  return (
    <div className="stack" style={{ maxWidth: 900 }}>
      <div className="row">
        <h1>Weekly review</h1>
        <span className="spacer" />
        <button
          className="btn"
          onClick={() => setSelectedWeek(addDays(weekStart, -7))}
          aria-label="Previous week"
        >
          ←
        </button>
        <button className="btn" onClick={() => setSelectedWeek(null)}>
          This week
        </button>
        <button
          className="btn"
          onClick={() => setSelectedWeek(addDays(weekStart, 7))}
          aria-label="Next week"
        >
          →
        </button>
      </div>
      <p className="subtitle">
        Week of{' '}
        {fromDateKey(weekStart).toLocaleDateString(undefined, {
          day: 'numeric',
          month: 'long',
          year: 'numeric',
        })}{' '}
        · {formatDuration(totalMs)} tracked · {completed.length} tasks completed
      </p>

      <section className="card">
        <h2 style={{ marginTop: 0 }}>Where your time went</h2>
        {rows.length === 0 && (
          <p className="muted">No time tracked this week. Use Focus mode to track time on tasks.</p>
        )}
        <div className="bars">
          {rows.map(([goalId, ms]) => {
            const goal = goalsById.get(goalId);
            const label = goalId === UNASSIGNED ? 'No goal' : (goal?.title ?? 'Deleted goal');
            return (
              <div key={goalId} className="bar-row">
                <span
                  title={label}
                  style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                >
                  {label}
                </span>
                <div className="bar-track">
                  <div
                    className="bar-fill"
                    style={{
                      width: `${(ms / maxMs) * 100}%`,
                      background: goal?.color ?? UNASSIGNED_COLOR,
                    }}
                  />
                </div>
                <span className="bar-value">{formatDuration(ms)}</span>
              </div>
            );
          })}
        </div>
      </section>

      {stalled.length > 0 && (
        <section className="card">
          <h2 style={{ marginTop: 0 }}>Stalled goals</h2>
          <p className="muted small">
            Active goals with no tracked time and no completed tasks this week.
          </p>
          <div className="row">
            {stalled.map((g) => (
              <span key={g.id} className="badge row">
                <span className="dot" style={{ background: g.color }} />
                {g.title}
              </span>
            ))}
          </div>
        </section>
      )}

      <section className="card">
        <h2 style={{ marginTop: 0 }}>Completed</h2>
        {completed.length === 0 && <p className="muted">Nothing completed this week.</p>}
        <ul>
          {completed.map((t) => (
            <li key={t.id}>
              {t.title}
              {t.goalId && <span className="muted small"> · {goalsById.get(t.goalId)?.title}</span>}
            </li>
          ))}
        </ul>
      </section>

      {review !== null && (
        <ReflectionForm key={weekStart} weekStart={weekStart} review={review} goals={goals} />
      )}
    </div>
  );
}

function ReflectionForm({
  weekStart,
  review,
  goals,
}: {
  weekStart: string;
  review: WeeklyReview | undefined;
  goals: Goal[];
}) {
  const [reflection, setReflection] = useState(review?.reflection ?? '');
  const [focus, setFocus] = useState<string[]>(review?.nextWeekFocus ?? []);
  const [saved, setSaved] = useState(false);
  const active = goals.filter((g) => g.status === GoalStatus.Active);

  function toggle(goalId: string) {
    setSaved(false);
    setFocus((current) =>
      current.includes(goalId) ? current.filter((id) => id !== goalId) : [...current, goalId],
    );
  }

  async function save() {
    await saveReview(store, weekStart, { reflection, nextWeekFocus: focus });
    setSaved(true);
  }

  return (
    <section className="card stack">
      <h2 style={{ marginTop: 0 }}>Reflection</h2>
      <textarea
        className="textarea"
        placeholder="What moved forward? What got in the way? What will you change next week?"
        value={reflection}
        onChange={(e) => {
          setSaved(false);
          setReflection(e.target.value);
        }}
        aria-label="Reflection"
      />
      <strong className="small">Focus goals for next week</strong>
      <div className="row">
        {active.map((g) => (
          <label key={g.id} className="badge row" style={{ cursor: 'pointer' }}>
            <input type="checkbox" checked={focus.includes(g.id)} onChange={() => toggle(g.id)} />
            <span className="dot" style={{ background: g.color }} />
            {g.title}
          </label>
        ))}
        {active.length === 0 && <span className="muted small">No active goals.</span>}
      </div>
      <div className="row">
        <button className="btn primary" onClick={() => void save()}>
          Save review
        </button>
        {saved && <span className="muted small">Saved</span>}
      </div>
    </section>
  );
}
