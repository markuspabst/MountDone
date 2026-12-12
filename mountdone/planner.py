"""Application use cases shared by the web UI and the MCP server."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, datetime, time

from mountdone import domain
from mountdone.domain import (
    Goal,
    GoalStatus,
    Milestone,
    NotFoundError,
    Priority,
    Task,
    TaskStatus,
    TimeEntry,
    User,
    ValidationError,
    WeeklyReview,
)
from mountdone.repository import Repository

GOAL_COLORS = (
    "#3b5bdb",
    "#0ca678",
    "#f08c00",
    "#e64980",
    "#7048e8",
    "#1098ad",
    "#d6336c",
    "#5c940d",
)
MAX_ESTIMATE_MINUTES = 24 * 60

Clock = Callable[[], datetime]


@dataclass(frozen=True)
class Snapshot:
    """All of a user's data, loaded once for a page or report."""

    goals: list[Goal]
    milestones: list[Milestone]
    tasks: list[Task]
    entries: list[TimeEntry]

    def goal_by_id(self) -> dict[int, Goal]:
        return {g.id: g for g in self.goals}


class Planner:
    """Use cases for one signed-in user. One instance per request; not thread-safe."""

    def __init__(self, repo: Repository, user: User, clock: Clock = domain.utc_now) -> None:
        self.repo = repo
        self.user = user
        self._clock = clock

    def now(self) -> datetime:
        return self._clock()

    def today(self) -> date:
        return domain.local_today(self.now(), self.user.zone)

    def week_start(self, day: date | None = None) -> date:
        return domain.start_of_week(day or self.today(), self.user.week_start)

    def snapshot(self) -> Snapshot:
        return Snapshot(
            goals=self.repo.goals(),
            milestones=self.repo.milestones(),
            tasks=self.repo.tasks(),
            entries=self.repo.time_entries(),
        )

    # Goals

    def create_goal(
        self, title: str, description: str = "", target_date: date | None = None
    ) -> int:
        color = GOAL_COLORS[self.repo.goal_count() % len(GOAL_COLORS)]
        return self.repo.insert_goal(
            domain.clean_title(title),
            domain.clean_text(description, "Description"),
            target_date,
            color,
        )

    def update_goal(
        self,
        goal_id: int,
        *,
        title: str | None = None,
        description: str | None = None,
        status: GoalStatus | None = None,
        target_date: date | None = None,
        clear_target_date: bool = False,
        color: str | None = None,
    ) -> None:
        values: dict[str, object] = {}
        if title is not None:
            values["title"] = domain.clean_title(title)
        if description is not None:
            values["description"] = domain.clean_text(description, "Description")
        if status is not None:
            values["status"] = status
        if target_date is not None or clear_target_date:
            values["target_date"] = target_date
        if color is not None:
            values["color"] = _clean_color(color)
        self.repo.update_goal(goal_id, **values)

    def delete_goal(self, goal_id: int) -> None:
        """Deletes the goal and its milestones; its tasks remain without a goal."""
        self.repo.delete_goal(goal_id)

    def add_milestone(self, goal_id: int, title: str) -> int:
        return self.repo.insert_milestone(goal_id, domain.clean_title(title, "Milestone"))

    def update_milestone(
        self, milestone_id: int, *, title: str | None = None, done: bool | None = None
    ) -> None:
        values: dict[str, object] = {}
        if title is not None:
            values["title"] = domain.clean_title(title, "Milestone")
        if done is not None:
            values["done"] = done
        self.repo.update_milestone(milestone_id, **values)

    def delete_milestone(self, milestone_id: int) -> None:
        self.repo.delete_milestone(milestone_id)

    # Tasks

    def create_task(
        self,
        title: str,
        *,
        goal_id: int | None = None,
        scheduled_date: date | None = None,
        scheduled_time: time | None = None,
        priority: Priority = Priority.NORMAL,
        estimate_minutes: int | None = None,
        notes: str = "",
    ) -> int:
        self._require_goal(goal_id)
        _require_day_for_time(scheduled_date, scheduled_time)
        column = [t for t in self.repo.tasks() if t.scheduled_date == scheduled_date]
        return self.repo.insert_task(
            title=domain.clean_title(title),
            notes=domain.clean_text(notes, "Notes"),
            goal_id=goal_id,
            priority=priority,
            scheduled_date=scheduled_date,
            scheduled_time=scheduled_time,
            estimate_minutes=_clean_estimate(estimate_minutes),
            position=max((t.position for t in column), default=-1) + 1,
        )

    def update_task(
        self,
        task_id: int,
        *,
        title: str | None = None,
        notes: str | None = None,
        goal_id: int | None = None,
        clear_goal: bool = False,
        priority: Priority | None = None,
        scheduled_date: date | None = None,
        unschedule: bool = False,
        scheduled_time: time | None = None,
        clear_time: bool = False,
        estimate_minutes: int | None = None,
        clear_estimate: bool = False,
    ) -> None:
        """Unscheduling also clears the time; a time needs a day."""
        values: dict[str, object] = {}
        if title is not None:
            values["title"] = domain.clean_title(title)
        if notes is not None:
            values["notes"] = domain.clean_text(notes, "Notes")
        if goal_id is not None or clear_goal:
            self._require_goal(goal_id)
            values["goal_id"] = goal_id
        if priority is not None:
            values["priority"] = priority
        if scheduled_date is not None or unschedule:
            values["scheduled_date"] = scheduled_date
        if scheduled_time is not None:
            day = (
                scheduled_date
                if "scheduled_date" in values
                else self.repo.task(task_id).scheduled_date
            )
            _require_day_for_time(day, scheduled_time)
            values["scheduled_time"] = scheduled_time
        elif clear_time or unschedule:
            values["scheduled_time"] = None
        if estimate_minutes is not None or clear_estimate:
            values["estimate_minutes"] = _clean_estimate(estimate_minutes)
        self.repo.update_task(task_id, **values)

    def move_task(
        self, task_id: int, scheduled_date: date | None, before_task_id: int | None
    ) -> None:
        """Moves a task to a day (None: backlog, which clears its time), before `before_task_id`
        or at the end. A task moved to another day keeps its time."""
        self.repo.task(task_id)
        column = sorted(
            (
                t
                for t in self.repo.tasks()
                if t.scheduled_date == scheduled_date and t.id != task_id
            ),
            key=lambda t: t.position,
        )
        index = next((i for i, t in enumerate(column) if t.id == before_task_id), None)
        if index is None:
            position = (column[-1].position + 1) if column else 0.0
        else:
            previous = column[index - 1].position if index > 0 else column[index].position - 1
            position = (previous + column[index].position) / 2
        values: dict[str, object] = {"scheduled_date": scheduled_date, "position": position}
        if scheduled_date is None:
            values["scheduled_time"] = None
        self.repo.update_task(task_id, **values)

    def set_done(self, task_id: int, *, done: bool) -> None:
        """Completing a task stops its running timer."""
        self.repo.task(task_id)
        now = self.now()
        self.repo.update_task(
            task_id,
            status=TaskStatus.DONE if done else TaskStatus.TODO,
            completed_at=now if done else None,
        )
        running = self.repo.running_entry()
        if done and running is not None and running.task_id == task_id:
            self.repo.stop_running_entry(now)

    def delete_task(self, task_id: int) -> None:
        self.repo.delete_task(task_id)

    # Timer

    def start_timer(self, task_id: int) -> None:
        """Starts a timer for the task; any running timer is stopped first."""
        self.repo.task(task_id)
        now = self.now()
        self.repo.stop_running_entry(now)
        self.repo.insert_entry(task_id, now)

    def stop_timer(self) -> None:
        self.repo.stop_running_entry(self.now())

    # Weekly review

    def save_review(self, week_start: date, reflection: str, next_week_focus: list[int]) -> None:
        for goal_id in next_week_focus:
            self._require_goal(goal_id)
        self.repo.save_review(
            WeeklyReview(
                week_start=self.week_start(week_start),
                reflection=domain.clean_text(reflection, "Reflection"),
                next_week_focus=next_week_focus,
            )
        )

    def _require_goal(self, goal_id: int | None) -> None:
        if goal_id is None:
            return
        try:
            self.repo.goal(goal_id)
        except NotFoundError as error:
            raise ValidationError(f"Goal {goal_id} not found") from error


def _require_day_for_time(day: date | None, at: time | None) -> None:
    if at is not None and day is None:
        raise ValidationError("A time needs a day; set the day too")


def _clean_estimate(minutes: int | None) -> int | None:
    if minutes is None:
        return None
    if not 0 < minutes <= MAX_ESTIMATE_MINUTES:
        raise ValidationError(f"Estimate must be between 1 and {MAX_ESTIMATE_MINUTES} minutes")
    return minutes


def _clean_color(color: str) -> str:
    valid = (
        len(color) == 7
        and color.startswith("#")
        and all(c in "0123456789abcdefABCDEF" for c in color[1:])
    )
    if not valid:
        raise ValidationError("Color must look like #3b5bdb")
    return color
