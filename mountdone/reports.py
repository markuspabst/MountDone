"""Read models for pages and MCP tools, computed from a Snapshot."""

from __future__ import annotations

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
    tracked_week_seconds: float
    tracked_by_task: dict[int, float]


@dataclass(frozen=True)
class DaySchedule:
    day: date
    hours: list[int]
    blocks: list[domain.DayBlock]
    now_minute: int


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


def day_schedule(planner: Planner, snap: Snapshot) -> DaySchedule:
    """Today's timed tasks laid out over the whole day."""
    today = planner.today()
    blocks = domain.day_blocks([t for t in snap.tasks if t.scheduled_date == today])
    now = planner.now().astimezone(planner.user.zone)
    return DaySchedule(
        day=today,
        hours=list(range(domain.HOURS_PER_DAY)),
        blocks=blocks,
        now_minute=now.hour * domain.MINUTES_PER_HOUR + now.minute,
    )


def today_report(planner: Planner, snap: Snapshot) -> TodayReport:
    today = planner.today()
    zone = planner.user.zone
    now = planner.now()
    week_start = planner.week_start()
    week_span = domain.day_range(week_start, week_start + timedelta(days=6), zone)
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
            snap.entries, snap.tasks, domain.day_range(today, today, zone), now
        ),
        tracked_week_seconds=sum(domain.overlap_seconds(e, *week_span, now) for e in snap.entries),
        tracked_by_task=domain.tracked_seconds_by_task(snap.entries, ALL_TIME, now),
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
