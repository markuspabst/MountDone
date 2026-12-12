"""Read models for pages and MCP tools, computed from a Snapshot."""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta

from mountdone import domain
from mountdone.domain import Goal, GoalProgress, GoalStatus, Task, TaskStatus, WeeklyReview
from mountdone.planner import Planner, Snapshot

# Open-ended span for all-time totals.
ALL_TIME = (datetime.min.replace(tzinfo=UTC), datetime.max.replace(tzinfo=UTC))


@dataclass(frozen=True)
class GoalSummary:
    goal: Goal
    progress: GoalProgress
    week_seconds: float
    total_seconds: float


@dataclass(frozen=True)
class TodayReport:
    today: date
    overdue: list[Task]
    planned: list[Task]
    done_today: list[Task]
    tracked_today: dict[int | None, float]


@dataclass(frozen=True)
class MonthCalendar:
    today: date
    weeks: list[list[date]]
    open_counts: dict[date, int]


@dataclass(frozen=True)
class WeekReport:
    week_start: date
    days: list[tuple[date, list[Task]]]
    backlog: list[Task]
    tracked: dict[int | None, float]
    completed: list[Task]
    stalled: list[Goal]
    review: WeeklyReview | None

    @property
    def week_end(self) -> date:
        return self.week_start + timedelta(days=domain.DAYS_PER_WEEK - 1)


def month_calendar(planner: Planner, snap: Snapshot) -> MonthCalendar:
    """Current month with the number of open tasks scheduled on each shown day."""
    today = planner.today()
    weeks = domain.month_grid(today, planner.user.week_start)
    shown = {d for week in weeks for d in week}
    counts = Counter(
        t.scheduled_date
        for t in snap.tasks
        if t.status == TaskStatus.TODO and t.scheduled_date in shown
    )
    return MonthCalendar(today=today, weeks=weeks, open_counts=dict(counts))


def today_report(planner: Planner, snap: Snapshot) -> TodayReport:
    today = planner.today()
    zone = planner.user.zone
    open_tasks = [t for t in snap.tasks if t.status == TaskStatus.TODO]
    return TodayReport(
        today=today,
        overdue=domain.sort_tasks(
            [t for t in open_tasks if t.scheduled_date is not None and t.scheduled_date < today]
        ),
        planned=domain.sort_tasks([t for t in open_tasks if t.scheduled_date == today]),
        done_today=[
            t
            for t in snap.tasks
            if t.completed_at is not None and t.completed_at.astimezone(zone).date() == today
        ],
        tracked_today=domain.tracked_seconds_by_goal(
            snap.entries, snap.tasks, domain.day_range(today, today, zone), planner.now()
        ),
    )


def goal_summaries(
    planner: Planner, snap: Snapshot, *, include_inactive: bool
) -> list[GoalSummary]:
    start = planner.week_start()
    week_span = domain.day_range(start, start + timedelta(days=6), planner.user.zone)
    now = planner.now()
    week = domain.tracked_seconds_by_goal(snap.entries, snap.tasks, week_span, now)
    total = domain.tracked_seconds_by_goal(snap.entries, snap.tasks, ALL_TIME, now)
    visible = {GoalStatus.ACTIVE, GoalStatus.PAUSED}
    return [
        GoalSummary(
            goal=g,
            progress=domain.goal_progress(g.id, snap.tasks, snap.milestones),
            week_seconds=week.get(g.id, 0.0),
            total_seconds=total.get(g.id, 0.0),
        )
        for g in snap.goals
        if include_inactive or g.status in visible
    ]


def week_report(planner: Planner, snap: Snapshot, week_start: date) -> WeekReport:
    days = domain.week_days(week_start)
    span = domain.day_range(days[0], days[-1], planner.user.zone)
    tracked = domain.tracked_seconds_by_goal(snap.entries, snap.tasks, span, planner.now())
    completed = domain.completed_in(snap.tasks, span)
    return WeekReport(
        week_start=week_start,
        days=[
            (d, domain.sort_tasks([t for t in snap.tasks if t.scheduled_date == d])) for d in days
        ],
        backlog=domain.sort_tasks(
            [t for t in snap.tasks if t.scheduled_date is None and t.status == TaskStatus.TODO]
        ),
        tracked=tracked,
        completed=completed,
        stalled=domain.stalled_goals(snap.goals, tracked, completed),
        review=planner.repo.review(week_start),
    )


def focus_queue(planner: Planner, snap: Snapshot) -> list[Task]:
    """Open tasks due today or earlier, most important first."""
    today = planner.today()
    return domain.sort_tasks(
        [
            t
            for t in snap.tasks
            if t.status == TaskStatus.TODO
            and t.scheduled_date is not None
            and t.scheduled_date <= today
        ]
    )


def task_seconds(snap: Snapshot, task_id: int, now: datetime) -> float:
    return sum(
        ((e.ended_at or now) - e.started_at).total_seconds()
        for e in snap.entries
        if e.task_id == task_id
    )
