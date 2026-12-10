import { useState } from 'react';
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import type { DragEndEvent } from '@dnd-kit/core';
import {
  addDays,
  fromDateKey,
  moveTask,
  startOfWeek,
  TaskStatus,
  toDateKey,
  weekDays,
} from '@mountdone/shared';
import type { Goal, Task } from '@mountdone/shared';
import { useGoals, useSettings, useTasks } from '../../app/queries.ts';
import { store } from '../../app/services.ts';
import { useUi } from '../uiContext.tsx';
import { byPriorityThenOrder } from '../taskOrder.ts';

/** Pixels the pointer must move before a press becomes a drag, so clicks still open the editor. */
const DRAG_ACTIVATION_DISTANCE = 5;
const BACKLOG = 'backlog';
const COLUMN_PREFIX = 'col:';
const TASK_PREFIX = 'task:';

export function WeekPage() {
  const settings = useSettings();
  const today = toDateKey(new Date());
  const [weekStart, setWeekStart] = useState<string | null>(null);
  const start = weekStart ?? startOfWeek(today, settings.weekStart);
  const days = weekDays(start);
  const tasks = useTasks();
  const goals = useGoals();
  const goalsById = new Map(goals.map((g) => [g.id, g]));
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: DRAG_ACTIVATION_DISTANCE } }),
    useSensor(KeyboardSensor),
  );

  const columnTasks = (date: string | null) =>
    tasks
      .filter((t) => t.scheduledDate === date && (date !== null || t.status === TaskStatus.Todo))
      .sort(byPriorityThenOrder);

  function onDragEnd({ active, over }: DragEndEvent) {
    if (over === null) {
      return;
    }
    const taskId = String(active.id).slice(TASK_PREFIX.length);
    const overId = String(over.id);
    if (overId === active.id) {
      return;
    }
    if (overId.startsWith(COLUMN_PREFIX)) {
      const column = overId.slice(COLUMN_PREFIX.length);
      void moveTask(store, taskId, column === BACKLOG ? null : column, null);
      return;
    }
    const target = tasks.find((t) => t.id === overId.slice(TASK_PREFIX.length));
    if (target !== undefined) {
      void moveTask(store, taskId, target.scheduledDate, target.id);
    }
  }

  const end = fromDateKey(days[6]!);
  return (
    <>
      <div className="row">
        <h1>Week</h1>
        <span className="spacer" />
        <button
          className="btn"
          onClick={() => setWeekStart(addDays(start, -7))}
          aria-label="Previous week"
        >
          ←
        </button>
        <button className="btn" onClick={() => setWeekStart(null)}>
          This week
        </button>
        <button
          className="btn"
          onClick={() => setWeekStart(addDays(start, 7))}
          aria-label="Next week"
        >
          →
        </button>
      </div>
      <p className="subtitle">
        {fromDateKey(start).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} –{' '}
        {end.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })} ·
        Drag tasks onto days. Put important work early in the week.
      </p>
      <DndContext sensors={sensors} onDragEnd={onDragEnd}>
        <div className="week">
          <Column
            id={BACKLOG}
            title="Unscheduled"
            tasks={columnTasks(null)}
            goalsById={goalsById}
            highlight={false}
          />
          {days.map((day) => (
            <Column
              key={day}
              id={day}
              title={fromDateKey(day).toLocaleDateString(undefined, {
                weekday: 'short',
                day: 'numeric',
              })}
              tasks={columnTasks(day)}
              goalsById={goalsById}
              highlight={day === today}
            />
          ))}
        </div>
      </DndContext>
    </>
  );
}

interface ColumnProps {
  id: string;
  title: string;
  tasks: Task[];
  goalsById: Map<string, Goal>;
  highlight: boolean;
}

function Column({ id, title, tasks, goalsById, highlight }: ColumnProps) {
  const ui = useUi();
  const { setNodeRef, isOver } = useDroppable({ id: COLUMN_PREFIX + id });
  const open = tasks.filter((t) => t.status === TaskStatus.Todo).length;
  return (
    <section
      ref={setNodeRef}
      className={`column${isOver ? ' over' : ''}${highlight ? ' today' : ''}`}
      aria-label={title}
      data-column={id}
    >
      <div className="column-header">
        <span>{title}</span>
        <span className="muted">{open}</span>
      </div>
      {tasks.map((t) => (
        <TaskCard key={t.id} task={t} goal={t.goalId ? goalsById.get(t.goalId) : undefined} />
      ))}
      <button
        className="btn ghost small"
        onClick={() => ui.editTask({ defaults: { scheduledDate: id === BACKLOG ? null : id } })}
      >
        + Add
      </button>
    </section>
  );
}

function TaskCard({ task, goal }: { task: Task; goal: Goal | undefined }) {
  const ui = useUi();
  const id = TASK_PREFIX + task.id;
  const drag = useDraggable({ id });
  const drop = useDroppable({ id });
  const style = drag.transform
    ? { transform: `translate(${drag.transform.x}px, ${drag.transform.y}px)`, zIndex: 5 }
    : undefined;
  const classes = [
    'task card-task',
    task.status === TaskStatus.Done ? 'done' : '',
    drag.isDragging ? 'dragging' : '',
    drop.isOver && !drag.isDragging ? 'drop-before' : '',
  ].join(' ');

  return (
    <div
      ref={(node) => {
        drag.setNodeRef(node);
        drop.setNodeRef(node);
      }}
      className={classes}
      style={style}
      {...drag.listeners}
      {...drag.attributes}
      onClick={() => ui.editTask({ taskId: task.id })}
    >
      {goal && <span className="dot" style={{ background: goal.color }} title={goal.title} />}
      <span className="task-title">{task.title}</span>
    </div>
  );
}
