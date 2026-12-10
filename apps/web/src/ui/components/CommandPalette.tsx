import { useMemo, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { useNavigate } from 'react-router';
import { TaskStatus } from '@mountdone/shared';
import { useGoals, useTasks } from '../../app/queries.ts';
import { useUi } from '../uiContext.tsx';
import { Dialog } from './Dialog.tsx';

interface Command {
  id: string;
  label: string;
  hint: string;
  run: () => void;
}

const MAX_RESULTS = 12;

export function CommandPalette({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const ui = useUi();
  const goals = useGoals();
  const tasks = useTasks();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);

  const commands = useMemo<Command[]>(() => {
    const go = (path: string) => () => void navigate(path);
    return [
      { id: 'new-task', label: 'New task', hint: 'N', run: () => ui.editTask({ defaults: {} }) },
      { id: 'new-goal', label: 'New goal', hint: 'action', run: go('/goals?new=1') },
      { id: 'today', label: 'Go to Today', hint: 'page', run: go('/') },
      { id: 'week', label: 'Go to Week planner', hint: 'page', run: go('/week') },
      { id: 'focus', label: 'Go to Focus', hint: 'F', run: go('/focus') },
      { id: 'goals', label: 'Go to Goals', hint: 'page', run: go('/goals') },
      { id: 'review', label: 'Go to Weekly review', hint: 'page', run: go('/review') },
      { id: 'settings', label: 'Go to Settings', hint: 'page', run: go('/settings') },
      ...goals.map((g) => ({
        id: `goal-${g.id}`,
        label: g.title,
        hint: 'goal',
        run: go(`/goals/${g.id}`),
      })),
      ...tasks
        .filter((t) => t.status === TaskStatus.Todo)
        .map((t) => ({
          id: `task-${t.id}`,
          label: t.title,
          hint: 'task',
          run: () => ui.editTask({ taskId: t.id }),
        })),
    ];
  }, [goals, tasks, navigate, ui]);

  const needle = query.trim().toLowerCase();
  const results = commands
    .filter((c) => c.label.toLowerCase().includes(needle))
    .slice(0, MAX_RESULTS);
  const active = Math.min(selected, Math.max(results.length - 1, 0));

  function execute(command: Command | undefined) {
    if (command === undefined) {
      return;
    }
    onClose();
    command.run();
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setSelected((active + 1) % Math.max(results.length, 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setSelected((active - 1 + results.length) % Math.max(results.length, 1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      execute(results[active]);
    }
  }

  return (
    <Dialog onClose={onClose}>
      <input
        className="palette-input"
        autoFocus
        placeholder="Type a command, goal or task…"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setSelected(0);
        }}
        onKeyDown={onKeyDown}
      />
      <ul className="palette-list" role="listbox">
        {results.map((c, i) => (
          <li
            key={c.id}
            role="option"
            aria-selected={i === active}
            className={i === active ? 'selected' : ''}
            onMouseEnter={() => setSelected(i)}
            onClick={() => execute(c)}
          >
            <span>{c.label}</span>
            <span className="muted small">{c.hint}</span>
          </li>
        ))}
        {results.length === 0 && <li className="muted">No matches</li>}
      </ul>
    </Dialog>
  );
}
