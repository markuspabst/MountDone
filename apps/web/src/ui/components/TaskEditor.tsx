import { useState } from 'react';
import type { FormEvent } from 'react';
import { createTask, deleteTask, Priority, updateTask } from '@mountdone/shared';
import type { Task, TaskInput } from '@mountdone/shared';
import { useGoals, useTask } from '../../app/queries.ts';
import { store } from '../../app/services.ts';
import { Dialog } from './Dialog.tsx';

interface Props {
  taskId: string | null;
  defaults: Partial<TaskInput>;
  onClose: () => void;
}

/** Create/edit dialog. Waits for the existing task to load before rendering the form. */
export function TaskEditor({ taskId, defaults, onClose }: Props) {
  const existing = useTask(taskId);
  if (existing === null) {
    return null;
  }
  return <TaskForm task={existing ?? null} defaults={defaults} onClose={onClose} />;
}

function TaskForm({
  task,
  defaults,
  onClose,
}: {
  task: Task | null;
  defaults: Partial<TaskInput>;
  onClose: () => void;
}) {
  const goals = useGoals();
  const [title, setTitle] = useState(task?.title ?? defaults.title ?? '');
  const [goalId, setGoalId] = useState(task?.goalId ?? defaults.goalId ?? '');
  const [priority, setPriority] = useState<Priority>(
    task?.priority ?? defaults.priority ?? Priority.Normal,
  );
  const [scheduledDate, setScheduledDate] = useState(
    task?.scheduledDate ?? defaults.scheduledDate ?? '',
  );
  const [estimate, setEstimate] = useState(
    String(task?.estimateMinutes ?? defaults.estimateMinutes ?? ''),
  );
  const [notes, setNotes] = useState(task?.notes ?? defaults.notes ?? '');

  async function submit(event: FormEvent) {
    event.preventDefault();
    const trimmed = title.trim();
    if (trimmed === '') {
      return;
    }
    const estimateMinutes = Number.parseInt(estimate, 10);
    const values = {
      title: trimmed,
      goalId: goalId === '' ? null : goalId,
      priority,
      scheduledDate: scheduledDate === '' ? null : scheduledDate,
      estimateMinutes:
        Number.isInteger(estimateMinutes) && estimateMinutes > 0 ? estimateMinutes : null,
      notes,
    };
    if (task === null) {
      await createTask(store, values);
    } else {
      await updateTask(store, task.id, values);
    }
    onClose();
  }

  async function remove() {
    if (task !== null && confirm(`Delete "${task.title}"?`)) {
      await deleteTask(store, task.id);
      onClose();
    }
  }

  return (
    <Dialog onClose={onClose}>
      <form className="stack" onSubmit={(e) => void submit(e)}>
        <strong>{task === null ? 'New task' : 'Edit task'}</strong>
        <input
          className="input"
          autoFocus
          placeholder="What needs doing?"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={500}
        />
        <div className="row">
          <label className="field">
            Goal
            <select className="select" value={goalId} onChange={(e) => setGoalId(e.target.value)}>
              <option value="">No goal</option>
              {goals.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.title}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Day
            <input
              className="input"
              type="date"
              value={scheduledDate}
              onChange={(e) => setScheduledDate(e.target.value)}
            />
          </label>
          <label className="field">
            Priority
            <select
              className="select"
              value={priority}
              onChange={(e) => setPriority(e.target.value as Priority)}
            >
              <option value={Priority.High}>High</option>
              <option value={Priority.Normal}>Normal</option>
              <option value={Priority.Low}>Low</option>
            </select>
          </label>
          <label className="field">
            Estimate (min)
            <input
              className="input"
              type="number"
              min={1}
              style={{ width: 100 }}
              value={estimate}
              onChange={(e) => setEstimate(e.target.value)}
            />
          </label>
        </div>
        <label className="field">
          Notes
          <textarea className="textarea" value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>
        <div className="row">
          {task !== null && (
            <button type="button" className="btn danger" onClick={() => void remove()}>
              Delete
            </button>
          )}
          <span className="spacer" />
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary">
            Save
          </button>
        </div>
      </form>
    </Dialog>
  );
}
