"""MCP endpoint (streamable HTTP at /mcp) so Claude can read and edit a user's plan.

Authentication: `Authorization: Bearer mdt_...` agent token created in Settings. The token selects
the user for every tool call.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator
from contextlib import contextmanager
from datetime import date
from typing import Any, Literal

from mcp.server.mcpserver import Context, MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp.server.streamable_http_manager import StreamableHTTPASGIApp
from mcp.server.transport_security import TransportSecuritySettings
from mcp.types import ToolAnnotations
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.types import Receive, Scope, Send

from mountdone import db, domain, reports
from mountdone.auth import AuthService
from mountdone.domain import (
    GoalStatus,
    NotFoundError,
    Priority,
    Task,
    TaskStatus,
    ValidationError,
)
from mountdone.planner import Planner
from mountdone.repository import Repository

BEARER_PREFIX = "Bearer "
MAX_TASKS_PER_CALL = 50
DEFAULT_TASK_LIMIT = 100

READ_ONLY = ToolAnnotations(read_only_hint=True, open_world_hint=False)
WRITE = ToolAnnotations(read_only_hint=False, destructive_hint=False, open_world_hint=False)
DELETE = ToolAnnotations(read_only_hint=False, destructive_hint=True, open_world_hint=False)

INSTRUCTIONS = (
    "MountDone is the user's goal and task planner. Call get_overview first. "
    "Dates are YYYY-MM-DD in the user's time zone. Link tasks to goals with goal_id."
)


def _bearer(headers: Any) -> str | None:
    value: str | None = headers.get("authorization")
    if value is None or not value.startswith(BEARER_PREFIX):
        return None
    return value[len(BEARER_PREFIX) :]


def _task_view(task: Task, goals: dict[int, domain.Goal]) -> dict[str, Any]:
    return {
        "id": task.id,
        "title": task.title,
        "status": task.status,
        "priority": task.priority,
        "scheduled_date": _iso(task.scheduled_date),
        "scheduled_time": None
        if task.scheduled_time is None
        else task.scheduled_time.strftime("%H:%M"),
        "goal_id": task.goal_id,
        "goal": goals[task.goal_id].title if task.goal_id in goals else None,
        "estimate_minutes": task.estimate_minutes,
        "notes": task.notes,
    }


def _iso(value: date | None) -> str | None:
    return None if value is None else value.isoformat()


def build_mcp(database_path: str) -> MCPServer:
    """Creates the MCP server with all tools; each call opens its own DB connection."""
    mcp = MCPServer(name="mountdone", version="2.0.0", instructions=INSTRUCTIONS)

    @contextmanager
    def planner_for(ctx: Context) -> Iterator[Planner]:
        request = ctx.request_context.request
        token = None if request is None else _bearer(request.headers)
        conn = db.connect(database_path)
        try:
            user = None if token is None else AuthService(conn).user_for_api_token(token)
            if user is None:
                raise ToolError("Invalid agent token. Create one in MountDone Settings.")
            planner = Planner(Repository(conn, user.id), user)
            with planner.repo.transaction():
                yield planner
        except (ValidationError, NotFoundError) as error:
            raise ToolError(str(error)) from error
        finally:
            conn.close()

    def day(value: str | None) -> date | None:
        try:
            return domain.parse_day(value)
        except ValidationError as error:
            raise ToolError(str(error)) from error

    _register_read_tools(mcp, planner_for, day)
    _register_write_tools(mcp, planner_for, day)
    return mcp


PlannerFor = Callable[[Context], Any]
DayParser = Callable[[str | None], date | None]


def _register_read_tools(mcp: MCPServer, planner_for: PlannerFor, day: DayParser) -> None:
    @mcp.tool(annotations=READ_ONLY)
    def get_overview(ctx: Context) -> dict[str, Any]:
        """Start here: today's date, current week, active goals with progress and hours this
        week, today's and overdue open tasks, and the running timer."""
        with planner_for(ctx) as planner:
            snap = planner.snapshot()
            goals = snap.goal_by_id()
            today = reports.today_report(planner, snap)
            running = planner.repo.running_entry()
            return {
                "today": today.today.isoformat(),
                "week_start": planner.week_start().isoformat(),
                "running_timer_task_id": None if running is None else running.task_id,
                "active_goals": [
                    {
                        "id": s.goal.id,
                        "title": s.goal.title,
                        "target_date": _iso(s.goal.target_date),
                        "tasks_done": s.progress.tasks_done,
                        "tasks_total": s.progress.tasks_total,
                        "hours_this_week": domain.hours(s.week_seconds),
                    }
                    for s in reports.goal_summaries(planner, snap, include_inactive=False)
                    if s.goal.status == GoalStatus.ACTIVE
                ],
                "today_tasks": [_task_view(t, goals) for t in today.planned],
                "overdue_tasks": [_task_view(t, goals) for t in today.overdue],
                "unscheduled_open_tasks": sum(
                    1 for t in snap.tasks if t.scheduled_date is None and not t.done
                ),
            }

    @mcp.tool(annotations=READ_ONLY)
    def list_goals(ctx: Context, include_inactive: bool = False) -> dict[str, Any]:  # noqa: FBT001, FBT002
        """Goals with description, milestones, task progress and tracked hours."""
        with planner_for(ctx) as planner:
            snap = planner.snapshot()
            return {
                "goals": [
                    {
                        "id": s.goal.id,
                        "title": s.goal.title,
                        "description": s.goal.description,
                        "status": s.goal.status,
                        "target_date": _iso(s.goal.target_date),
                        "tasks_done": s.progress.tasks_done,
                        "tasks_total": s.progress.tasks_total,
                        "hours_this_week": domain.hours(s.week_seconds),
                        "hours_total": domain.hours(s.total_seconds),
                        "milestones": [
                            {"id": m.id, "title": m.title, "done": m.done}
                            for m in snap.milestones
                            if m.goal_id == s.goal.id
                        ],
                    }
                    for s in reports.goal_summaries(
                        planner, snap, include_inactive=include_inactive
                    )
                ]
            }

    @mcp.tool(annotations=READ_ONLY)
    def list_tasks(
        ctx: Context,
        status: Literal["todo", "done", "all"] = "todo",
        goal_id: int | None = None,
        date_from: str | None = None,
        date_to: str | None = None,
        unscheduled_only: bool = False,  # noqa: FBT001, FBT002
        query: str | None = None,
        limit: int = DEFAULT_TASK_LIMIT,
    ) -> dict[str, Any]:
        """Search tasks. date_from/date_to filter by scheduled day; query matches title/notes."""
        start, end = day(date_from), day(date_to)
        needle = (query or "").lower()
        with planner_for(ctx) as planner:
            snap = planner.snapshot()
            matches = [
                t
                for t in snap.tasks
                if (status == "all" or t.status == status)
                and (goal_id is None or t.goal_id == goal_id)
                and (not unscheduled_only or t.scheduled_date is None)
                and (start is None or (t.scheduled_date is not None and t.scheduled_date >= start))
                and (end is None or (t.scheduled_date is not None and t.scheduled_date <= end))
                and needle in f"{t.title}\n{t.notes}".lower()
            ]
            goals = snap.goal_by_id()
            return {
                "total": len(matches),
                "tasks": [_task_view(t, goals) for t in matches[: max(1, limit)]],
            }

    @mcp.tool(annotations=READ_ONLY)
    def get_week(ctx: Context, week_start: str | None = None) -> dict[str, Any]:
        """One week: tasks per day, hours per goal, completed tasks, stalled goals and the
        saved weekly review. week_start may be any day of the week (default: current)."""
        requested = day(week_start)
        with planner_for(ctx) as planner:
            snap = planner.snapshot()
            goals = snap.goal_by_id()
            week = reports.week_report(planner, snap, planner.week_start(requested))
            return {
                "week_start": week.week_start.isoformat(),
                "days": [
                    {"date": d.isoformat(), "tasks": [_task_view(t, goals) for t in tasks]}
                    for d, tasks in week.days
                ],
                "hours_by_goal": [
                    {"goal": goals[g].title if g in goals else "No goal", "hours": domain.hours(s)}
                    for g, s in week.tracked.items()
                ],
                "completed_tasks": [_task_view(t, goals) for t in week.completed],
                "stalled_goals": [{"id": g.id, "title": g.title} for g in week.stalled],
                "review": None
                if week.review is None
                else {
                    "reflection": week.review.reflection,
                    "next_week_focus": week.review.next_week_focus,
                },
            }


def _register_write_tools(mcp: MCPServer, planner_for: PlannerFor, day: DayParser) -> None:
    @mcp.tool(annotations=WRITE)
    def create_goal(
        ctx: Context,
        title: str,
        description: str = "",
        target_date: str | None = None,
        milestones: list[str] | None = None,
    ) -> dict[str, Any]:
        """Create a long-term goal, optionally with milestones (concrete, checkable outcomes)."""
        target = day(target_date)
        with planner_for(ctx) as planner:
            goal_id = planner.create_goal(title, description, target)
            for milestone in milestones or []:
                planner.add_milestone(goal_id, milestone)
            return {"created_goal_id": goal_id}

    @mcp.tool(annotations=WRITE)
    def update_goal(
        ctx: Context,
        goal_id: int,
        title: str | None = None,
        description: str | None = None,
        status: GoalStatus | None = None,
        target_date: str | None = None,
    ) -> dict[str, Any]:
        """Change a goal. target_date "" removes the date."""
        target = day(target_date)
        with planner_for(ctx) as planner:
            planner.update_goal(
                goal_id,
                title=title,
                description=description,
                status=status,
                target_date=target,
                clear_target_date=target_date == "",
            )
            return {"updated_goal_id": goal_id}

    @mcp.tool(annotations=WRITE)
    def add_milestone(ctx: Context, goal_id: int, title: str) -> dict[str, Any]:
        """Add a milestone to a goal."""
        with planner_for(ctx) as planner:
            return {"created_milestone_id": planner.add_milestone(goal_id, title)}

    @mcp.tool(annotations=WRITE)
    def update_milestone(
        ctx: Context,
        milestone_id: int,
        title: str | None = None,
        done: bool | None = None,  # noqa: FBT001
    ) -> dict[str, Any]:
        """Rename a milestone or mark it reached (done=true) / open."""
        with planner_for(ctx) as planner:
            planner.update_milestone(milestone_id, title=title, done=done)
            return {"updated_milestone_id": milestone_id}

    @mcp.tool(annotations=WRITE)
    def create_tasks(ctx: Context, tasks: list[dict[str, Any]]) -> dict[str, Any]:
        """Create up to 50 tasks. Each: title (required), goal_id, scheduled_date (YYYY-MM-DD;
        omit for backlog), scheduled_time (HH:MM local start; needs scheduled_date),
        priority (high|normal|low), estimate_minutes (also the length in the day view), notes."""
        if not 0 < len(tasks) <= MAX_TASKS_PER_CALL:
            raise ToolError(f"Pass 1 to {MAX_TASKS_PER_CALL} tasks")
        with planner_for(ctx) as planner:
            created = []
            for item in tasks:
                try:
                    task_id = planner.create_task(
                        str(item["title"]),
                        goal_id=item.get("goal_id"),
                        scheduled_date=day(item.get("scheduled_date")),
                        scheduled_time=domain.parse_time(item.get("scheduled_time")),
                        priority=Priority(item.get("priority", Priority.NORMAL)),
                        estimate_minutes=item.get("estimate_minutes"),
                        notes=str(item.get("notes", "")),
                    )
                except (KeyError, ValueError) as error:
                    raise ToolError(f"Invalid task {item!r}: {error}") from error
                created.append({"id": task_id, "title": item["title"]})
            return {"created": created}

    @mcp.tool(annotations=WRITE)
    def update_task(
        ctx: Context,
        task_id: int,
        title: str | None = None,
        notes: str | None = None,
        goal_id: int | None = None,
        remove_goal: bool = False,  # noqa: FBT001, FBT002
        priority: Priority | None = None,
        scheduled_date: str | None = None,
        scheduled_time: str | None = None,
        estimate_minutes: int | None = None,
    ) -> dict[str, Any]:
        """Change a task. scheduled_date plans it; "" moves it to the backlog (and clears the
        time). scheduled_time (HH:MM) sets the start time; "" clears it."""
        scheduled = day(scheduled_date)
        with planner_for(ctx) as planner:
            planner.update_task(
                task_id,
                title=title,
                notes=notes,
                goal_id=goal_id,
                clear_goal=remove_goal,
                priority=priority,
                scheduled_date=scheduled,
                unschedule=scheduled_date == "",
                scheduled_time=domain.parse_time(scheduled_time),
                clear_time=scheduled_time == "",
                estimate_minutes=estimate_minutes,
            )
            return {"updated_task_id": task_id}

    @mcp.tool(annotations=WRITE)
    def complete_task(ctx: Context, task_id: int, done: bool = True) -> dict[str, Any]:  # noqa: FBT001, FBT002
        """Mark a task done, or reopen it with done=false."""
        with planner_for(ctx) as planner:
            planner.set_done(task_id, done=done)
            return {"task_id": task_id, "status": TaskStatus.DONE if done else TaskStatus.TODO}

    @mcp.tool(annotations=DELETE)
    def delete_task(ctx: Context, task_id: int) -> dict[str, Any]:
        """Delete a task permanently."""
        with planner_for(ctx) as planner:
            planner.delete_task(task_id)
            return {"deleted_task_id": task_id}

    @mcp.tool(annotations=WRITE)
    def save_weekly_review(
        ctx: Context,
        reflection: str,
        next_week_focus: list[int] | None = None,
        week_start: str | None = None,
    ) -> dict[str, Any]:
        """Save the reflection and next-week focus goal ids for a week (default: current)."""
        requested = day(week_start)
        with planner_for(ctx) as planner:
            week = planner.week_start(requested)
            planner.save_review(week, reflection, next_week_focus or [])
            return {"saved_week": week.isoformat()}


class AuthenticatedMcpApp:
    """ASGI app for /mcp that rejects requests without a valid agent token before MCP runs."""

    def __init__(self, mcp: MCPServer, database_path: str) -> None:
        # DNS-rebinding protection checks Host against localhost; it does not apply here because
        # every request must carry a bearer token, and the server runs behind arbitrary hosts.
        mcp.streamable_http_app(
            stateless_http=True,
            json_response=True,
            transport_security=TransportSecuritySettings(enable_dns_rebinding_protection=False),
        )
        self.session_manager = mcp.session_manager
        self._inner = StreamableHTTPASGIApp(self.session_manager)
        self._database_path = database_path

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        token = _bearer(Request(scope).headers)
        conn = db.connect(self._database_path)
        try:
            valid = token is not None and AuthService(conn).user_for_api_token(token) is not None
        finally:
            conn.close()
        if not valid:
            response = JSONResponse({"error": "Missing or invalid agent token"}, status_code=401)
            await response(scope, receive, send)
            return
        await self._inner(scope, receive, send)
