"""Form actions (POST routes). Each action runs in one transaction and redirects back."""

from __future__ import annotations

import json
import logging
from typing import Annotated

from fastapi import APIRouter, Depends, Form, Request, Response, UploadFile
from fastapi.responses import HTMLResponse, RedirectResponse

from mountdone import domain
from mountdone.auth import SESSION_LIFETIME, AuthService, RateLimiter
from mountdone.backup import import_data
from mountdone.config import Config
from mountdone.domain import GoalStatus, Priority, Theme, ValidationError, WeekStart
from mountdone.web import pages
from mountdone.web.deps import (
    SESSION_COOKIE,
    Conn,
    CurrentPlanner,
    CurrentUser,
    client_ip,
    get_config,
    require_same_origin,
    safe_next,
)

log = logging.getLogger(__name__)

LOGIN_ATTEMPTS_PER_MINUTE = 10
SECONDS_PER_MINUTE = 60
MAX_IMPORT_BYTES = 20 * 1024 * 1024

login_limiter = RateLimiter(LOGIN_ATTEMPTS_PER_MINUTE, SECONDS_PER_MINUTE)


def _same_origin(request: Request, config: Annotated[Config, Depends(get_config)]) -> None:
    require_same_origin(request, config)


router = APIRouter(dependencies=[Depends(_same_origin)])

OptionalStr = Annotated[str, Form()]


def back(next_url: str) -> RedirectResponse:
    return RedirectResponse(safe_next(next_url), status_code=303)


def _optional_int(value: str, what: str) -> int | None:
    if value.strip() == "":
        return None
    try:
        return int(value)
    except ValueError as error:
        raise ValidationError(f"{what} must be a whole number") from error


# --- Auth -------------------------------------------------------------------------------------


def _start_session(request: Request, token: str) -> RedirectResponse:
    response = RedirectResponse("/", status_code=303)
    response.set_cookie(
        SESSION_COOKIE,
        token,
        max_age=int(SESSION_LIFETIME.total_seconds()),
        httponly=True,
        samesite="lax",
        secure=request.url.scheme == "https",
    )
    return response


def _login_error(request: Request, message: str) -> HTMLResponse:
    config = get_config(request)
    response = pages.render(
        request, "login.html", None, error=message, allow_registration=config.allow_registration
    )
    response.status_code = 400
    return response


@router.post("/login", response_model=None)
def login(
    request: Request,
    conn: Conn,
    username: OptionalStr,
    password: OptionalStr,
    timezone: OptionalStr = "UTC",
) -> Response:
    if not login_limiter.allow(client_ip(request, get_config(request))):
        return _login_error(request, "Too many attempts. Wait a minute and try again.")
    token = AuthService(conn).login(username, password, timezone)
    if token is None:
        log.warning("login failed for username=%s", username.strip()[:64])
        return _login_error(request, "Invalid username or password")
    return _start_session(request, token)


@router.post("/register", response_model=None)
def register(
    request: Request,
    conn: Conn,
    username: OptionalStr,
    password: OptionalStr,
    timezone: OptionalStr = "UTC",
) -> Response:
    config = get_config(request)
    if not config.allow_registration:
        return _login_error(request, "Registration is disabled on this server")
    if not login_limiter.allow(client_ip(request, config)):
        return _login_error(request, "Too many attempts. Wait a minute and try again.")
    try:
        token = AuthService(conn).register(username, password, timezone)
    except ValidationError as error:
        return _login_error(request, str(error))
    if token is None:
        return _login_error(request, "Username is already taken")
    log.info("user registered: %s", username.strip())
    return _start_session(request, token)


@router.post("/logout")
def logout(request: Request, conn: Conn) -> RedirectResponse:
    token = request.cookies.get(SESSION_COOKIE)
    if token is not None:
        AuthService(conn).logout(token)
    response = RedirectResponse("/login", status_code=303)
    response.delete_cookie(SESSION_COOKIE)
    return response


# --- Tasks ------------------------------------------------------------------------------------


@router.post("/tasks")
def create_task(
    planner: CurrentPlanner,
    title: OptionalStr,
    goal_id: OptionalStr = "",
    scheduled_date: OptionalStr = "",
    scheduled_time: OptionalStr = "",
    priority: OptionalStr = Priority.NORMAL,
    estimate_minutes: OptionalStr = "",
    notes: OptionalStr = "",
    next: OptionalStr = "/",
) -> RedirectResponse:
    with planner.repo.transaction():
        planner.create_task(
            title,
            goal_id=_optional_int(goal_id, "Goal"),
            scheduled_date=domain.parse_day(scheduled_date),
            scheduled_time=domain.parse_time(scheduled_time),
            priority=Priority(priority),
            estimate_minutes=_optional_int(estimate_minutes, "Estimate"),
            notes=notes,
        )
    return back(next)


@router.post("/tasks/{task_id}")
def update_task(
    planner: CurrentPlanner,
    task_id: int,
    title: OptionalStr,
    goal_id: OptionalStr = "",
    scheduled_date: OptionalStr = "",
    scheduled_time: OptionalStr = "",
    priority: OptionalStr = Priority.NORMAL,
    estimate_minutes: OptionalStr = "",
    notes: OptionalStr = "",
    next: OptionalStr = "/",
) -> RedirectResponse:
    goal = _optional_int(goal_id, "Goal")
    day = domain.parse_day(scheduled_date)
    at = domain.parse_time(scheduled_time)
    estimate = _optional_int(estimate_minutes, "Estimate")
    with planner.repo.transaction():
        planner.update_task(
            task_id,
            title=title,
            notes=notes,
            goal_id=goal,
            clear_goal=goal is None,
            priority=Priority(priority),
            scheduled_date=day,
            unschedule=day is None,
            scheduled_time=at,
            clear_time=at is None,
            estimate_minutes=estimate,
            clear_estimate=estimate is None,
        )
    return back(next)


@router.post("/tasks/{task_id}/done")
def set_done(
    planner: CurrentPlanner,
    task_id: int,
    done: OptionalStr = "true",
    next: OptionalStr = "/",
) -> RedirectResponse:
    with planner.repo.transaction():
        planner.set_done(task_id, done=done == "true")
    return back(next)


@router.post("/tasks/{task_id}/delete")
def delete_task(
    planner: CurrentPlanner,
    task_id: int,
    next: OptionalStr = "/",
) -> RedirectResponse:
    planner.delete_task(task_id)
    return back(next)


@router.post("/tasks/{task_id}/move", status_code=204)
def move_task(
    planner: CurrentPlanner,
    task_id: int,
    scheduled_date: OptionalStr = "",
    before: OptionalStr = "",
) -> None:
    """Called by the week planner's drag and drop."""
    with planner.repo.transaction():
        planner.move_task(
            task_id, domain.parse_day(scheduled_date), _optional_int(before, "Before")
        )


@router.post("/tasks/{task_id}/schedule", status_code=204)
def schedule_task(
    planner: CurrentPlanner,
    task_id: int,
    scheduled_date: OptionalStr = "",
    scheduled_time: OptionalStr = "",
) -> None:
    """Called by the day view's drag and drop."""
    day = domain.parse_day(scheduled_date)
    with planner.repo.transaction():
        planner.update_task(
            task_id,
            scheduled_date=day,
            unschedule=day is None,
            scheduled_time=domain.parse_time(scheduled_time),
        )


@router.post("/tasks/{task_id}/timer")
def start_timer(planner: CurrentPlanner, task_id: int, next: OptionalStr = "") -> RedirectResponse:
    """Opens Focus for the task unless the form asks to return elsewhere (e.g. Today)."""
    with planner.repo.transaction():
        planner.start_timer(task_id)
    return back(next or f"/focus/{task_id}")


@router.post("/timer/stop")
def stop_timer(planner: CurrentPlanner, next: OptionalStr = "/focus") -> RedirectResponse:
    planner.stop_timer()
    return back(next)


# --- Goals ------------------------------------------------------------------------------------


@router.post("/goals")
def create_goal(
    planner: CurrentPlanner, title: OptionalStr, target_date: OptionalStr = ""
) -> RedirectResponse:
    goal_id = planner.create_goal(title, target_date=domain.parse_day(target_date))
    return back(f"/goals/{goal_id}")


@router.post("/goals/{goal_id}")
def update_goal(
    planner: CurrentPlanner,
    goal_id: int,
    title: OptionalStr,
    description: OptionalStr = "",
    status: OptionalStr = GoalStatus.ACTIVE,
    target_date: OptionalStr = "",
    color: OptionalStr = "#3b5bdb",
) -> RedirectResponse:
    day = domain.parse_day(target_date)
    planner.update_goal(
        goal_id,
        title=title,
        description=description,
        status=GoalStatus(status),
        target_date=day,
        clear_target_date=day is None,
        color=color,
    )
    return back(f"/goals/{goal_id}")


@router.post("/goals/{goal_id}/delete")
def delete_goal(planner: CurrentPlanner, goal_id: int) -> RedirectResponse:
    planner.delete_goal(goal_id)
    return back("/goals")


@router.post("/goals/{goal_id}/milestones")
def add_milestone(planner: CurrentPlanner, goal_id: int, title: OptionalStr) -> RedirectResponse:
    planner.add_milestone(goal_id, title)
    return back(f"/goals/{goal_id}")


@router.post("/milestones/{milestone_id}")
def update_milestone(
    planner: CurrentPlanner,
    milestone_id: int,
    done: OptionalStr = "",
    delete: OptionalStr = "",
    next: OptionalStr = "/goals",
) -> RedirectResponse:
    if delete == "true":
        planner.delete_milestone(milestone_id)
    else:
        planner.update_milestone(milestone_id, done=done == "true")
    return back(next)


# --- Review -----------------------------------------------------------------------------------


@router.post("/review")
def save_review(
    planner: CurrentPlanner,
    week_start: OptionalStr,
    reflection: OptionalStr = "",
    focus: Annotated[list[int] | None, Form()] = None,
) -> RedirectResponse:
    week = domain.parse_day(week_start)
    if week is None:
        raise ValidationError("Week is missing")
    with planner.repo.transaction():
        planner.save_review(week, reflection, focus or [])
    return back(f"/review?start={week.isoformat()}&saved=1")


# --- Settings, tokens, backup -----------------------------------------------------------------


@router.post("/settings")
def save_settings(
    conn: Conn,
    user: CurrentUser,
    theme: OptionalStr = Theme.SYSTEM,
    week_start: OptionalStr = str(int(WeekStart.MONDAY)),
    timezone: OptionalStr = "UTC",
) -> RedirectResponse:
    AuthService(conn).update_preferences(
        user.id, week_start=WeekStart(int(week_start)), theme=Theme(theme), timezone=timezone
    )
    return back("/settings")


@router.post("/tokens")
def create_token(
    request: Request, conn: Conn, planner: CurrentPlanner, name: OptionalStr = "Claude"
) -> HTMLResponse:
    """Renders the settings page directly so the plain token never appears in a URL."""
    _, token = AuthService(conn).create_api_token(planner.user.id, name)
    log.info("api token created for user_id=%s", planner.user.id)
    return pages.settings_page(request, planner, conn, new_token=token)


@router.post("/tokens/{token_id}/delete")
def revoke_token(conn: Conn, user: CurrentUser, token_id: int) -> RedirectResponse:
    if AuthService(conn).revoke_api_token(user.id, token_id):
        log.info("api token %s revoked for user_id=%s", token_id, user.id)
    return back("/settings")


@router.post("/import")
async def import_backup(planner: CurrentPlanner, file: UploadFile) -> RedirectResponse:
    raw = await file.read(MAX_IMPORT_BYTES + 1)
    if len(raw) > MAX_IMPORT_BYTES:
        raise ValidationError("Backup file is too large")
    try:
        data = json.loads(raw)
    except ValueError as error:
        raise ValidationError("File is not valid JSON") from error
    with planner.repo.transaction():
        import_data(planner, data)
    return back("/settings")
