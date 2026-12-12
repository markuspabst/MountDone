"""Domain model and pure planning logic (no I/O).

Timestamps are timezone-aware UTC datetimes. A "day" is a `date` in the user's time zone.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import UTC, date, datetime, time, timedelta
from enum import IntEnum, StrEnum
from zoneinfo import ZoneInfo

DAYS_PER_WEEK = 7
SECONDS_PER_HOUR = 3600
MAX_TITLE_LENGTH = 500
MAX_TEXT_LENGTH = 20_000
MINUTES_PER_HOUR = 60
HOURS_PER_DAY = 24
MINUTES_PER_DAY = HOURS_PER_DAY * MINUTES_PER_HOUR
# Day view length of a timed task without an estimate.
DEFAULT_BLOCK_MINUTES = 30


class GoalStatus(StrEnum):
    ACTIVE = "active"
    PAUSED = "paused"
    DONE = "done"
    ARCHIVED = "archived"


class TaskStatus(StrEnum):
    TODO = "todo"
    DONE = "done"


class Priority(StrEnum):
    HIGH = "high"
    NORMAL = "normal"
    LOW = "low"


PRIORITY_RANK = {Priority.HIGH: 0, Priority.NORMAL: 1, Priority.LOW: 2}


class WeekStart(IntEnum):
    """Python weekday numbers: Monday = 0, Sunday = 6."""

    MONDAY = 0
    SUNDAY = 6


class Theme(StrEnum):
    SYSTEM = "system"
    LIGHT = "light"
    DARK = "dark"


class ValidationError(ValueError):
    """Invalid user or agent input; the message is safe to show."""


class NotFoundError(LookupError):
    """Entity does not exist or belongs to another user."""


@dataclass(frozen=True)
class User:
    id: int
    username: str
    timezone: str
    week_start: WeekStart
    theme: Theme

    @property
    def zone(self) -> ZoneInfo:
        return ZoneInfo(self.timezone)


@dataclass(frozen=True)
class Goal:
    id: int
    title: str
    description: str
    status: GoalStatus
    target_date: date | None
    color: str
    position: int


@dataclass(frozen=True)
class Milestone:
    id: int
    goal_id: int
    title: str
    done: bool
    position: int


@dataclass(frozen=True)
class Task:
    id: int
    title: str
    notes: str
    goal_id: int | None
    status: TaskStatus
    priority: Priority
    scheduled_date: date | None
    estimate_minutes: int | None
    position: float
    completed_at: datetime | None
    # Local start time on `scheduled_date`; None means "some time that day".
    scheduled_time: time | None = None

    @property
    def done(self) -> bool:
        return self.status == TaskStatus.DONE


@dataclass(frozen=True)
class TimeEntry:
    id: int
    task_id: int | None
    started_at: datetime
    ended_at: datetime | None  # None while running


@dataclass(frozen=True)
class WeeklyReview:
    week_start: date
    reflection: str
    next_week_focus: list[int] = field(default_factory=list)


@dataclass(frozen=True)
class GoalProgress:
    tasks_done: int
    tasks_total: int
    milestones_done: int
    milestones_total: int

    @property
    def percent(self) -> int:
        if self.tasks_total == 0:
            return 0
        return round(100 * self.tasks_done / self.tasks_total)


# --- Validation -----------------------------------------------------------------------------


def clean_title(value: str, what: str = "Title") -> str:
    title = value.strip()
    if not title:
        raise ValidationError(f"{what} must not be empty")
    if len(title) > MAX_TITLE_LENGTH:
        raise ValidationError(f"{what} must be at most {MAX_TITLE_LENGTH} characters")
    return title


def clean_text(value: str, what: str = "Text") -> str:
    if len(value) > MAX_TEXT_LENGTH:
        raise ValidationError(f"{what} must be at most {MAX_TEXT_LENGTH} characters")
    return value


def parse_day(value: str | None) -> date | None:
    """Parses `YYYY-MM-DD`; empty means no date."""
    if value is None or value == "":
        return None
    try:
        return date.fromisoformat(value)
    except ValueError as error:
        raise ValidationError(f"Invalid date '{value}', expected YYYY-MM-DD") from error


def parse_time(value: str | None) -> time | None:
    """Parses `HH:MM`; empty means no time."""
    if value is None or value == "":
        return None
    try:
        parsed = time.fromisoformat(value)
    except ValueError as error:
        raise ValidationError(f"Invalid time '{value}', expected HH:MM") from error
    return parsed.replace(second=0, microsecond=0)


# --- Dates ----------------------------------------------------------------------------------


def utc_now() -> datetime:
    return datetime.now(UTC)


def local_today(now: datetime, zone: ZoneInfo) -> date:
    return now.astimezone(zone).date()


def start_of_week(day: date, week_start: WeekStart) -> date:
    offset = (day.weekday() - week_start) % DAYS_PER_WEEK
    return day - timedelta(days=offset)


def week_days(first: date) -> list[date]:
    return [first + timedelta(days=i) for i in range(DAYS_PER_WEEK)]


def day_range(first: date, last: date, zone: ZoneInfo) -> tuple[datetime, datetime]:
    """Half-open UTC interval covering the local days `first` through `last`."""
    start = datetime.combine(first, datetime.min.time(), zone)
    end = datetime.combine(last + timedelta(days=1), datetime.min.time(), zone)
    return start.astimezone(UTC), end.astimezone(UTC)


@dataclass(frozen=True)
class DayBlock:
    """A timed task placed in the day view; minutes count from local midnight."""

    task: Task
    start_minute: int
    end_minute: int
    lane: int
    lanes: int


def day_blocks(tasks: list[Task]) -> list[DayBlock]:
    """Places timed tasks side by side where they overlap, like a calendar day view.

    Each group of transitively overlapping tasks shares a lane count, so blocks in a group
    have equal width:

        09:00 |[A   ][B   ]|   A and B overlap: 2 lanes
        09:30 |[A   ]      |
        10:00 |[C         ]|   C overlaps nothing: 1 lane
    """
    timed = sorted(
        (t for t in tasks if t.scheduled_time is not None),
        key=lambda t: (t.scheduled_time, t.position),
    )
    placed: list[tuple[Task, int, int, int]] = []
    groups: list[list[int]] = []  # indexes into `placed`
    lane_ends: list[int] = []  # per lane of the current group: end minute of its last block
    group_end = -1
    for task in timed:
        assert task.scheduled_time is not None
        start = task.scheduled_time.hour * MINUTES_PER_HOUR + task.scheduled_time.minute
        end = min(start + (task.estimate_minutes or DEFAULT_BLOCK_MINUTES), MINUTES_PER_DAY)
        if start >= group_end:
            groups.append([])
            lane_ends = []
        lane = next((i for i, lane_end in enumerate(lane_ends) if lane_end <= start), None)
        if lane is None:
            lane = len(lane_ends)
            lane_ends.append(end)
        else:
            lane_ends[lane] = end
        group_end = max(group_end, end)
        groups[-1].append(len(placed))
        placed.append((task, start, end, lane))

    blocks: list[DayBlock] = []
    for group in groups:
        lanes = max(placed[i][3] for i in group) + 1
        for i in group:
            task, start, end, lane = placed[i]
            blocks.append(DayBlock(task, start, end, lane, lanes))
    return blocks


# --- Stats ----------------------------------------------------------------------------------


def overlap_seconds(entry: TimeEntry, start: datetime, end: datetime, now: datetime) -> float:
    """Seconds of `entry` inside [start, end). Running entries count up to `now`."""
    entry_end = entry.ended_at or now
    return max(0.0, (min(entry_end, end) - max(entry.started_at, start)).total_seconds())


def tracked_seconds_by_goal(
    entries: list[TimeEntry],
    tasks: list[Task],
    span: tuple[datetime, datetime],
    now: datetime,
) -> dict[int | None, float]:
    """Tracked seconds per goal id inside `span`; key None collects time without a goal."""
    goal_of_task = {task.id: task.goal_id for task in tasks}
    totals: dict[int | None, float] = {}
    for entry in entries:
        seconds = overlap_seconds(entry, span[0], span[1], now)
        if seconds == 0:
            continue
        goal_id = goal_of_task.get(entry.task_id) if entry.task_id is not None else None
        totals[goal_id] = totals.get(goal_id, 0.0) + seconds
    return totals


def tracked_seconds_by_task(
    entries: list[TimeEntry], span: tuple[datetime, datetime], now: datetime
) -> dict[int, float]:
    totals: dict[int, float] = {}
    for entry in entries:
        if entry.task_id is None:
            continue
        totals[entry.task_id] = totals.get(entry.task_id, 0.0) + overlap_seconds(entry, *span, now)
    return totals


def goal_progress(goal_id: int, tasks: list[Task], milestones: list[Milestone]) -> GoalProgress:
    goal_tasks = [t for t in tasks if t.goal_id == goal_id]
    goal_milestones = [m for m in milestones if m.goal_id == goal_id]
    return GoalProgress(
        tasks_done=sum(t.done for t in goal_tasks),
        tasks_total=len(goal_tasks),
        milestones_done=sum(m.done for m in goal_milestones),
        milestones_total=len(goal_milestones),
    )


def completed_in(tasks: list[Task], span: tuple[datetime, datetime]) -> list[Task]:
    return [t for t in tasks if t.completed_at is not None and span[0] <= t.completed_at < span[1]]


def stalled_goals(
    goals: list[Goal], tracked: dict[int | None, float], completed: list[Task]
) -> list[Goal]:
    """Active goals with neither tracked time nor completed tasks in the period."""
    goals_with_completions = {t.goal_id for t in completed}
    return [
        g
        for g in goals
        if g.status == GoalStatus.ACTIVE
        and g.id not in tracked
        and g.id not in goals_with_completions
    ]


def sort_tasks(tasks: list[Task]) -> list[Task]:
    """Display order inside a list: priority first, then manual position."""
    return sorted(tasks, key=lambda t: (PRIORITY_RANK[t.priority], t.position))


def format_duration(seconds: float) -> str:
    """`1h 05m`, `12m`, `0m`."""
    minutes = int(seconds // 60)
    hours, minutes = divmod(minutes, 60)
    return f"{hours}h {minutes:02d}m" if hours else f"{minutes}m"


def format_minute_of_day(minute: int) -> str:
    """`570` -> `09:30`; `1440` -> `24:00` for blocks ending at midnight."""
    hours, minutes = divmod(minute, MINUTES_PER_HOUR)
    return f"{hours:02d}:{minutes:02d}"


def hours(seconds: float) -> float:
    return round(seconds / SECONDS_PER_HOUR, 2)
