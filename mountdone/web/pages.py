"""HTML pages (GET routes)."""

from __future__ import annotations

import sqlite3
from datetime import date, timedelta
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Query, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse
from fastapi.templating import Jinja2Templates

from mountdone import domain, reports
from mountdone.auth import AuthService
from mountdone.backup import export_data
from mountdone.domain import GoalStatus, NotFoundError, Priority, TaskStatus
from mountdone.planner import Planner
from mountdone.web.deps import SESSION_COOKIE, Conn, CurrentPlanner, get_config, safe_next

TEMPLATES = Jinja2Templates(directory=Path(__file__).parent / "templates")
TEMPLATES.env.filters["duration"] = domain.format_duration
TEMPLATES.env.filters["minute_of_day"] = domain.format_minute_of_day
TEMPLATES.env.globals.update(GoalStatus=GoalStatus, Priority=Priority, TaskStatus=TaskStatus)

router = APIRouter()


def render(
    request: Request, template: str, planner: Planner | None, **context: Any
) -> HTMLResponse:
    """Renders a page; signed-in pages get the user, today and the running timer."""
    if planner is not None:
        running = planner.repo.running_entry()
        context.update(
            user=planner.user,
            today=planner.today(),
            running=running,
            running_task=None
            if running is None or running.task_id is None
            else _task_or_none(planner, running.task_id),
        )
    return TEMPLATES.TemplateResponse(request, template, context)


def _task_or_none(planner: Planner, task_id: int) -> domain.Task | None:
    try:
        return planner.repo.task(task_id)
    except NotFoundError:
        return None


@router.get("/login")
def login_page(request: Request, conn: Conn, error: str | None = None) -> HTMLResponse:
    token = request.cookies.get(SESSION_COOKIE)
    if token is not None and AuthService(conn).user_for_session(token) is not None:
        return RedirectResponse("/", status_code=303)  # type: ignore[return-value]
    config = get_config(request)
    return render(
        request, "login.html", None, error=error, allow_registration=config.allow_registration
    )


@router.get("/")
def today_page(request: Request, planner: CurrentPlanner) -> HTMLResponse:
    snap = planner.snapshot()
    return render(
        request,
        "today.html",
        planner,
        nav="today",
        report=reports.today_report(planner, snap),
        schedule=reports.day_schedule(planner, snap),
        goals=snap.goal_by_id(),
        goal_list=snap.goals,
    )


@router.get("/week")
def week_page(request: Request, planner: CurrentPlanner, start: str | None = None) -> HTMLResponse:
    snap = planner.snapshot()
    week_start = planner.week_start(domain.parse_day(start))
    return render(
        request,
        "week.html",
        planner,
        nav="week",
        week=reports.week_report(planner, snap, week_start),
        goals=snap.goal_by_id(),
        prev_week=week_start - timedelta(days=7),
        next_week=week_start + timedelta(days=7),
    )


@router.get("/goals")
def goals_page(
    request: Request, planner: CurrentPlanner, *, show_all: bool = Query(default=False, alias="all")
) -> HTMLResponse:
    snap = planner.snapshot()
    return render(
        request,
        "goals.html",
        planner,
        nav="goals",
        summaries=reports.goal_summaries(planner, snap, include_inactive=show_all),
        show_all=show_all,
    )


@router.get("/goals/{goal_id}")
def goal_page(request: Request, planner: CurrentPlanner, goal_id: int) -> HTMLResponse:
    goal = planner.repo.goal(goal_id)
    snap = planner.snapshot()
    tasks = [t for t in snap.tasks if t.goal_id == goal_id]
    return render(
        request,
        "goal.html",
        planner,
        nav="goals",
        goal=goal,
        milestones=[m for m in snap.milestones if m.goal_id == goal_id],
        open_tasks=domain.sort_tasks([t for t in tasks if not t.done]),
        done_tasks=[t for t in tasks if t.done],
        goals={goal.id: goal},
    )


@router.get("/tasks/new")
def new_task_page(
    request: Request,
    planner: CurrentPlanner,
    date_: str | None = Query(None, alias="date"),
    time_: str | None = Query(None, alias="time"),
    goal: int | None = None,
    next: str = "/",
) -> HTMLResponse:
    return render(
        request,
        "task_form.html",
        planner,
        task=None,
        goal_list=planner.repo.goals(),
        defaults={"scheduled_date": date_ or "", "scheduled_time": time_ or "", "goal_id": goal},
        next=safe_next(next),
    )


@router.get("/tasks/{task_id}")
def edit_task_page(
    request: Request,
    planner: CurrentPlanner,
    task_id: int,
    next: str = "/",
) -> HTMLResponse:
    return render(
        request,
        "task_form.html",
        planner,
        task=planner.repo.task(task_id),
        goal_list=planner.repo.goals(),
        defaults={},
        next=safe_next(next),
    )


@router.get("/focus")
@router.get("/focus/{task_id}")
def focus_page(
    request: Request, planner: CurrentPlanner, task_id: int | None = None
) -> HTMLResponse:
    snap = planner.snapshot()
    queue = reports.focus_queue(planner, snap)
    running = planner.repo.running_entry()
    current_id = (
        task_id or (running.task_id if running else None) or (queue[0].id if queue else None)
    )
    task = next((t for t in snap.tasks if t.id == current_id), None)
    upcoming = [t for t in queue if task is None or t.id != task.id]
    is_running = running is not None and task is not None and running.task_id == task.id
    return render(
        request,
        "focus.html",
        planner,
        nav="focus",
        task=task,
        goal=None if task is None or task.goal_id is None else snap.goal_by_id().get(task.goal_id),
        is_running=is_running,
        total_seconds=0 if task is None else reports.task_seconds(snap, task.id, planner.now()),
        upcoming=upcoming,
    )


@router.get("/review")
def review_page(
    request: Request, planner: CurrentPlanner, start: str | None = None
) -> HTMLResponse:
    snap = planner.snapshot()
    week_start = planner.week_start(domain.parse_day(start))
    week = reports.week_report(planner, snap, week_start)
    rows = sorted(week.tracked.items(), key=lambda item: -item[1])
    return render(
        request,
        "review.html",
        planner,
        nav="review",
        week=week,
        rows=rows,
        max_seconds=max((s for _, s in rows), default=1),
        goals=snap.goal_by_id(),
        active_goals=[g for g in snap.goals if g.status == GoalStatus.ACTIVE],
        prev_week=week_start - timedelta(days=7),
        next_week=week_start + timedelta(days=7),
    )


@router.get("/settings")
def settings_route(request: Request, planner: CurrentPlanner, conn: Conn) -> HTMLResponse:
    return settings_page(request, planner, conn)


def settings_page(
    request: Request, planner: Planner, conn: sqlite3.Connection, new_token: str | None = None
) -> HTMLResponse:
    """`new_token` is only passed internally right after creation, never via the URL."""
    return render(
        request,
        "settings.html",
        planner,
        nav="settings",
        tokens=AuthService(conn).api_tokens(planner.user.id),
        new_token=new_token,
        base_url=str(request.base_url).rstrip("/"),
    )


@router.get("/search")
def search(planner: CurrentPlanner, q: str = "") -> JSONResponse:
    """Command-menu search over open tasks and goals."""
    needle = q.strip().lower()
    goals = [
        {"label": g.title, "hint": "goal", "url": f"/goals/{g.id}"}
        for g in planner.repo.goals()
        if needle in g.title.lower()
    ]
    tasks = [
        {"label": t.title, "hint": "task", "url": f"/tasks/{t.id}"}
        for t in planner.repo.tasks()
        if t.status == TaskStatus.TODO and needle in t.title.lower()
    ]
    return JSONResponse((goals + tasks)[:20])


@router.get("/export")
def export(planner: CurrentPlanner) -> JSONResponse:
    filename = f"mountdone-{planner.user.username}-{date.today().isoformat()}.json"
    return JSONResponse(
        export_data(planner),
        headers={"content-disposition": f'attachment; filename="{filename}"'},
    )
