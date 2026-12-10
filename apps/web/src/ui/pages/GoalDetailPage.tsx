import { useState } from 'react';
import type { FormEvent } from 'react';
import { useNavigate, useParams, Link } from 'react-router';
import {
  addMilestone,
  deleteGoal,
  deleteMilestone,
  GoalStatus,
  TaskStatus,
  updateGoal,
  updateMilestone,
} from '@mountdone/shared';
import type { Goal } from '@mountdone/shared';
import { useGoals, useMilestones, useTasks } from '../../app/queries.ts';
import { store } from '../../app/services.ts';
import { TaskRow } from '../components/TaskRow.tsx';
import { useUi } from '../uiContext.tsx';
import { byPriorityThenOrder } from '../taskOrder.ts';

export function GoalDetailPage() {
  const { goalId } = useParams();
  const goal = useGoals().find((g) => g.id === goalId);
  if (goal === undefined) {
    return (
      <p className="muted">
        Goal not found. <Link to="/goals">Back to goals</Link>
      </p>
    );
  }
  // Keyed so local form state resets when navigating between goals.
  return <GoalDetail key={goal.id} goal={goal} />;
}

function GoalDetail({ goal }: { goal: Goal }) {
  const navigate = useNavigate();
  const ui = useUi();
  const tasks = useTasks().filter((t) => t.goalId === goal.id);
  const milestones = useMilestones()
    .filter((m) => m.goalId === goal.id)
    .sort((a, b) => a.order - b.order);
  const [title, setTitle] = useState(goal.title);
  const [description, setDescription] = useState(goal.description);
  const [milestoneTitle, setMilestoneTitle] = useState('');

  const open = tasks.filter((t) => t.status === TaskStatus.Todo).sort(byPriorityThenOrder);
  const done = tasks.filter((t) => t.status === TaskStatus.Done);

  async function saveTitle() {
    const trimmed = title.trim();
    if (trimmed === '') {
      setTitle(goal.title);
      return;
    }
    if (trimmed !== goal.title) {
      await updateGoal(store, goal.id, { title: trimmed });
    }
  }

  async function submitMilestone(event: FormEvent) {
    event.preventDefault();
    const trimmed = milestoneTitle.trim();
    if (trimmed !== '') {
      await addMilestone(store, goal.id, trimmed);
      setMilestoneTitle('');
    }
  }

  async function remove() {
    if (confirm(`Delete goal "${goal.title}"? Its tasks are kept without a goal.`)) {
      await deleteGoal(store, goal.id);
      void navigate('/goals');
    }
  }

  return (
    <div className="stack" style={{ maxWidth: 900 }}>
      <Link to="/goals" className="small">
        ← Goals
      </Link>
      <div className="row">
        <input
          type="color"
          value={goal.color}
          onChange={(e) => void updateGoal(store, goal.id, { color: e.target.value })}
          aria-label="Goal color"
        />
        <input
          className="input"
          style={{ flex: 1, fontSize: 22, fontWeight: 700 }}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => void saveTitle()}
          aria-label="Goal title"
          maxLength={500}
        />
      </div>
      <div className="row">
        <label className="field">
          Status
          <select
            className="select"
            value={goal.status}
            onChange={(e) =>
              void updateGoal(store, goal.id, { status: e.target.value as GoalStatus })
            }
          >
            {Object.values(GoalStatus).map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Target date
          <input
            className="input"
            type="date"
            value={goal.targetDate ?? ''}
            onChange={(e) =>
              void updateGoal(store, goal.id, {
                targetDate: e.target.value === '' ? null : e.target.value,
              })
            }
          />
        </label>
        <span className="spacer" />
        <button className="btn danger" onClick={() => void remove()}>
          Delete goal
        </button>
      </div>
      <label className="field">
        Why it matters / definition of done
        <textarea
          className="textarea"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          onBlur={() =>
            description !== goal.description && void updateGoal(store, goal.id, { description })
          }
        />
      </label>

      <h2>Milestones</h2>
      <div className="stack">
        {milestones.map((m) => (
          <div key={m.id} className={`task${m.done ? ' done' : ''}`}>
            <button
              className={`check${m.done ? ' checked' : ''}`}
              aria-label={m.done ? 'Mark milestone open' : 'Mark milestone reached'}
              onClick={() => void updateMilestone(store, m.id, { done: !m.done })}
            />
            <span className="task-title">{m.title}</span>
            <button
              className="btn ghost small"
              onClick={() => void deleteMilestone(store, m.id)}
              aria-label="Delete milestone"
            >
              ✕
            </button>
          </div>
        ))}
        <form className="row" onSubmit={(e) => void submitMilestone(e)}>
          <input
            className="input"
            style={{ flex: 1 }}
            placeholder="Add a milestone, e.g. “First customer onboarded”"
            value={milestoneTitle}
            onChange={(e) => setMilestoneTitle(e.target.value)}
            aria-label="New milestone"
          />
          <button className="btn" type="submit">
            Add
          </button>
        </form>
      </div>

      <div className="row">
        <h2>Tasks</h2>
        <span className="spacer" />
        <button className="btn" onClick={() => ui.editTask({ defaults: { goalId: goal.id } })}>
          + Task for this goal
        </button>
      </div>
      <div className="stack">
        {open.map((t) => (
          <TaskRow key={t.id} task={t} goal={goal} />
        ))}
        {open.length === 0 && (
          <p className="muted">No open tasks. What is the next concrete step?</p>
        )}
        {done.map((t) => (
          <TaskRow key={t.id} task={t} goal={goal} />
        ))}
      </div>
    </div>
  );
}
