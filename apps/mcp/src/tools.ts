import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  addMilestone,
  createGoal,
  createTask,
  DateKey,
  deleteTask,
  GoalStatus,
  Priority,
  RecordType,
  saveReview,
  setTaskDone,
  startOfWeek,
  toDateKey,
  updateGoal,
  updateMilestone,
  updateTask,
} from '@mountdone/shared';
import type { WeekStart } from '@mountdone/shared';
import type { RemoteStore } from './remoteStore.ts';
import { goalsView, overview, tasksView, weekView } from './views.ts';

export interface ToolContext {
  store: RemoteStore;
  weekStart: WeekStart;
  now: () => Date;
}

const MAX_TASKS_PER_CALL = 50;
const DEFAULT_TASK_LIMIT = 100;
const MAX_TASK_LIMIT = 500;

const READ_ONLY = { readOnlyHint: true, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

function json(data: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] };
}

const Id = z.string().min(1).max(64);
const Title = z.string().trim().min(1).max(500);
const PriorityInput = z.enum(Priority);

export function registerTools(server: McpServer, ctx: ToolContext): void {
  registerReadTools(server, ctx);
  registerGoalTools(server, ctx);
  registerTaskTools(server, ctx);
}

function registerReadTools(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'get_overview',
    {
      title: 'Overview',
      description:
        "Start here. Today's date, current week, active goals with progress and hours this week, " +
        "today's and overdue open tasks, and the running timer.",
      annotations: READ_ONLY,
    },
    async () => {
      await ctx.store.refresh();
      return json(await overview(ctx.store, ctx.weekStart, ctx.now()));
    },
  );

  server.registerTool(
    'list_goals',
    {
      title: 'List goals',
      description: 'Goals with description, milestones, task progress and tracked hours.',
      inputSchema: {
        include_inactive: z
          .boolean()
          .default(false)
          .describe('Also return done and archived goals (active and paused are always included)'),
      },
      annotations: READ_ONLY,
    },
    async ({ include_inactive }) => {
      await ctx.store.refresh();
      return json(await goalsView(ctx.store, include_inactive, ctx.weekStart, ctx.now()));
    },
  );

  server.registerTool(
    'list_tasks',
    {
      title: 'List tasks',
      description: 'Search and filter tasks. Dates are YYYY-MM-DD in the local time zone.',
      inputSchema: {
        status: z.enum(['todo', 'done', 'all']).default('todo'),
        goal_id: Id.optional(),
        from: DateKey.optional().describe('Scheduled on or after this day'),
        to: DateKey.optional().describe('Scheduled on or before this day'),
        unscheduled: z
          .boolean()
          .optional()
          .describe('true: only backlog tasks; false: only scheduled'),
        query: z.string().max(200).optional().describe('Case-insensitive text in title or notes'),
        limit: z.number().int().min(1).max(MAX_TASK_LIMIT).default(DEFAULT_TASK_LIMIT),
      },
      annotations: READ_ONLY,
    },
    async (input) => {
      await ctx.store.refresh();
      return json(
        await tasksView(ctx.store, {
          status: input.status,
          goalId: input.goal_id,
          from: input.from,
          to: input.to,
          unscheduled: input.unscheduled,
          query: input.query,
          limit: input.limit,
        }),
      );
    },
  );

  server.registerTool(
    'get_week',
    {
      title: 'Week',
      description:
        'One week: tasks per day, hours per goal, completed tasks, stalled goals, and the saved weekly review.',
      inputSchema: {
        week_start: DateKey.optional().describe(
          'Any day of the week; defaults to the current week',
        ),
      },
      annotations: READ_ONLY,
    },
    async ({ week_start }) => {
      await ctx.store.refresh();
      const start = startOfWeek(week_start ?? toDateKey(ctx.now()), ctx.weekStart);
      return json(await weekView(ctx.store, start, ctx.now()));
    },
  );
}

async function requireGoal(ctx: ToolContext, goalId: string | null | undefined): Promise<void> {
  if (goalId === null || goalId === undefined) {
    return;
  }
  const goal = await ctx.store.get(RecordType.Goal, goalId);
  if (goal === undefined || goal.deletedAt !== null) {
    throw new Error(`Goal ${goalId} not found. Use list_goals to get valid ids.`);
  }
}

function registerGoalTools(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'create_goal',
    {
      title: 'Create goal',
      description:
        'Create a long-term goal. Optionally add milestones (concrete, checkable outcomes).',
      inputSchema: {
        title: Title,
        description: z
          .string()
          .max(20_000)
          .optional()
          .describe('Why it matters / definition of done'),
        target_date: DateKey.optional(),
        milestones: z.array(Title).max(20).optional(),
      },
      annotations: WRITE,
    },
    async (input) => {
      await ctx.store.refresh();
      const goal = await createGoal(
        ctx.store,
        {
          title: input.title,
          description: input.description,
          targetDate: input.target_date ?? null,
        },
        ctx.now(),
      );
      for (const milestone of input.milestones ?? []) {
        await addMilestone(ctx.store, goal.id, milestone, ctx.now());
      }
      return json({ created: { id: goal.id, title: goal.title } });
    },
  );

  server.registerTool(
    'update_goal',
    {
      title: 'Update goal',
      description: 'Change title, description, status or target date of a goal.',
      inputSchema: {
        goal_id: Id,
        title: Title.optional(),
        description: z.string().max(20_000).optional(),
        status: z.enum(GoalStatus).optional(),
        target_date: DateKey.nullable().optional().describe('null removes the target date'),
      },
      annotations: WRITE,
    },
    async (input) => {
      await ctx.store.refresh();
      await requireGoal(ctx, input.goal_id);
      await updateGoal(
        ctx.store,
        input.goal_id,
        {
          ...(input.title !== undefined && { title: input.title }),
          ...(input.description !== undefined && { description: input.description }),
          ...(input.status !== undefined && { status: input.status }),
          ...(input.target_date !== undefined && { targetDate: input.target_date }),
        },
        ctx.now(),
      );
      return json({ updated: input.goal_id });
    },
  );

  server.registerTool(
    'add_milestone',
    {
      title: 'Add milestone',
      description: 'Add a milestone to a goal.',
      inputSchema: { goal_id: Id, title: Title },
      annotations: WRITE,
    },
    async ({ goal_id, title }) => {
      await ctx.store.refresh();
      await requireGoal(ctx, goal_id);
      await addMilestone(ctx.store, goal_id, title, ctx.now());
      return json({ added: title });
    },
  );

  server.registerTool(
    'update_milestone',
    {
      title: 'Update milestone',
      description: 'Rename a milestone or mark it reached / open.',
      inputSchema: { milestone_id: Id, title: Title.optional(), done: z.boolean().optional() },
      annotations: WRITE,
    },
    async ({ milestone_id, title, done }) => {
      await ctx.store.refresh();
      await updateMilestone(
        ctx.store,
        milestone_id,
        { ...(title !== undefined && { title }), ...(done !== undefined && { done }) },
        ctx.now(),
      );
      return json({ updated: milestone_id });
    },
  );

  server.registerTool(
    'save_weekly_review',
    {
      title: 'Save weekly review',
      description:
        'Save the reflection and next-week focus goals for a week (replaces existing text).',
      inputSchema: {
        week_start: DateKey.optional().describe(
          'Any day of the week; defaults to the current week',
        ),
        reflection: z.string().max(20_000),
        next_week_focus: z
          .array(Id)
          .max(100)
          .default([])
          .describe('Goal ids to focus on next week'),
      },
      annotations: WRITE,
    },
    async (input) => {
      await ctx.store.refresh();
      for (const goalId of input.next_week_focus) {
        await requireGoal(ctx, goalId);
      }
      const start = startOfWeek(input.week_start ?? toDateKey(ctx.now()), ctx.weekStart);
      await saveReview(
        ctx.store,
        start,
        { reflection: input.reflection, nextWeekFocus: input.next_week_focus },
        ctx.now(),
      );
      return json({ saved: start });
    },
  );
}

function registerTaskTools(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'create_tasks',
    {
      title: 'Create tasks',
      description:
        'Create one or more tasks. Without scheduled_date a task goes to the unscheduled backlog.',
      inputSchema: {
        tasks: z
          .array(
            z.object({
              title: Title,
              goal_id: Id.optional(),
              scheduled_date: DateKey.optional(),
              priority: PriorityInput.default(Priority.Normal),
              estimate_minutes: z
                .number()
                .int()
                .positive()
                .max(24 * 60)
                .optional(),
              notes: z.string().max(20_000).optional(),
            }),
          )
          .min(1)
          .max(MAX_TASKS_PER_CALL),
      },
      annotations: WRITE,
    },
    async ({ tasks }) => {
      await ctx.store.refresh();
      for (const task of tasks) {
        await requireGoal(ctx, task.goal_id);
      }
      const created = [];
      for (const task of tasks) {
        const record = await createTask(
          ctx.store,
          {
            title: task.title,
            goalId: task.goal_id ?? null,
            scheduledDate: task.scheduled_date ?? null,
            priority: task.priority,
            estimateMinutes: task.estimate_minutes ?? null,
            notes: task.notes,
          },
          ctx.now(),
        );
        created.push({ id: record.id, title: record.title });
      }
      return json({ created });
    },
  );

  server.registerTool(
    'update_task',
    {
      title: 'Update task',
      description:
        'Change a task. Use scheduled_date to (re)plan it; null moves it to the backlog.',
      inputSchema: {
        task_id: Id,
        title: Title.optional(),
        notes: z.string().max(20_000).optional(),
        goal_id: Id.nullable().optional().describe('null unlinks the goal'),
        priority: PriorityInput.optional(),
        scheduled_date: DateKey.nullable().optional(),
        estimate_minutes: z
          .number()
          .int()
          .positive()
          .max(24 * 60)
          .nullable()
          .optional(),
      },
      annotations: WRITE,
    },
    async (input) => {
      await ctx.store.refresh();
      await requireGoal(ctx, input.goal_id);
      await updateTask(
        ctx.store,
        input.task_id,
        {
          ...(input.title !== undefined && { title: input.title }),
          ...(input.notes !== undefined && { notes: input.notes }),
          ...(input.goal_id !== undefined && { goalId: input.goal_id }),
          ...(input.priority !== undefined && { priority: input.priority }),
          ...(input.scheduled_date !== undefined && { scheduledDate: input.scheduled_date }),
          ...(input.estimate_minutes !== undefined && { estimateMinutes: input.estimate_minutes }),
        },
        ctx.now(),
      );
      return json({ updated: input.task_id });
    },
  );

  server.registerTool(
    'complete_task',
    {
      title: 'Complete task',
      description: 'Mark a task done (or reopen it with done=false).',
      inputSchema: { task_id: Id, done: z.boolean().default(true) },
      annotations: WRITE,
    },
    async ({ task_id, done }) => {
      await ctx.store.refresh();
      await setTaskDone(ctx.store, task_id, done, ctx.now());
      return json({ task_id, done });
    },
  );

  server.registerTool(
    'delete_task',
    {
      title: 'Delete task',
      description: 'Delete a task. It disappears from the app on all devices.',
      inputSchema: { task_id: Id },
      annotations: { ...WRITE, destructiveHint: true },
    },
    async ({ task_id }) => {
      await ctx.store.refresh();
      await deleteTask(ctx.store, task_id, ctx.now());
      return json({ deleted: task_id });
    },
  );
}
