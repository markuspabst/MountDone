import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Priority, setTaskDone, TaskStatus } from '@mountdone/shared';
import type { Goal, Task } from '@mountdone/shared';
import { store } from '../../app/services.ts';
import { useUi } from '../uiContext.tsx';

const COMPLETE_ANIMATION_MS = 450;

interface Props {
  task: Task;
  goal: Goal | undefined;
  overdue?: boolean;
}

export function TaskRow({ task, goal, overdue = false }: Props) {
  const ui = useUi();
  const navigate = useNavigate();
  const [completing, setCompleting] = useState(false);
  const done = task.status === TaskStatus.Done;

  async function toggle() {
    if (!done) {
      setCompleting(true);
      await new Promise((resolve) => setTimeout(resolve, COMPLETE_ANIMATION_MS));
      setCompleting(false);
    }
    await setTaskDone(store, task.id, !done);
  }

  return (
    <div className={`task${done ? ' done' : ''}${completing ? ' completing' : ''}`}>
      <button
        className={`check${done || completing ? ' checked' : ''}`}
        aria-label={done ? 'Mark as not done' : 'Mark as done'}
        onClick={() => void toggle()}
      />
      <span className="task-title" onClick={() => ui.editTask({ taskId: task.id })}>
        {task.title}
      </span>
      {overdue && <span className="badge overdue">overdue · {task.scheduledDate}</span>}
      {task.priority === Priority.High && <span className="badge high">high</span>}
      {task.estimateMinutes !== null && <span className="badge">{task.estimateMinutes}m</span>}
      {goal && (
        <span className="badge row" title={goal.title}>
          <span className="dot" style={{ background: goal.color }} />
          {goal.title}
        </span>
      )}
      {!done && (
        <button
          className="btn ghost small"
          title="Focus on this task"
          onClick={() => void navigate(`/focus/${task.id}`)}
        >
          ▶ Focus
        </button>
      )}
    </div>
  );
}
