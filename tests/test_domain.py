from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

import pytest

from mountdone import domain
from mountdone.domain import Priority, Task, TaskStatus, TimeEntry, ValidationError, WeekStart

BERLIN = ZoneInfo("Europe/Berlin")


def task(task_id: int, **overrides: object) -> Task:
    values: dict[str, object] = {
        "id": task_id,
        "title": f"t{task_id}",
        "notes": "",
        "goal_id": None,
        "status": TaskStatus.TODO,
        "priority": Priority.NORMAL,
        "scheduled_date": None,
        "estimate_minutes": None,
        "position": 0.0,
        "completed_at": None,
    }
    values.update(overrides)
    return Task(**values)  # type: ignore[arg-type]


def at(hour: int, minute: int = 0, day: int = 8) -> datetime:
    return datetime(2026, 12, day, hour, minute, tzinfo=UTC)


def test_start_of_week() -> None:
    thursday = date(2026, 12, 10)
    assert domain.start_of_week(thursday, WeekStart.MONDAY) == date(2026, 12, 7)
    assert domain.start_of_week(thursday, WeekStart.SUNDAY) == date(2026, 12, 6)
    assert domain.start_of_week(date(2026, 12, 6), WeekStart.MONDAY) == date(2026, 11, 30)


def test_parse_time() -> None:
    assert domain.parse_time("09:30") == time(9, 30)
    assert domain.parse_time("09:30:45") == time(9, 30)
    assert domain.parse_time("") is None
    with pytest.raises(ValidationError, match="HH:MM"):
        domain.parse_time("25:00")


def blocks_by_title(tasks: list[Task]) -> dict[str, tuple[int, int, int, int]]:
    return {
        b.task.title: (b.start_minute, b.end_minute, b.lane, b.lanes)
        for b in domain.day_blocks(tasks)
    }


def test_day_blocks_place_overlapping_tasks_side_by_side() -> None:
    tasks = [
        task(1, title="A", scheduled_time=time(9, 0), estimate_minutes=60),
        task(2, title="B", scheduled_time=time(9, 30)),
        task(3, title="C", scheduled_time=time(10, 0)),
        task(4, title="D", scheduled_time=time(11, 0)),
        task(5, title="untimed"),
    ]
    assert blocks_by_title(tasks) == {
        # A and B overlap; C starts when both end, so it gets the full width.
        "A": (540, 600, 0, 2),
        "B": (570, 600, 1, 2),
        "C": (600, 630, 0, 1),
        "D": (660, 690, 0, 1),
    }


def test_format_minute_of_day() -> None:
    assert domain.format_minute_of_day(570) == "09:30"
    assert domain.format_minute_of_day(domain.MINUTES_PER_DAY) == "24:00"


def test_day_blocks_end_at_midnight() -> None:
    late = task(1, title="late", scheduled_time=time(23, 45), estimate_minutes=60)
    assert blocks_by_title([late]) == {"late": (1425, 1440, 0, 1)}


def test_day_range_uses_local_midnight() -> None:
    start, end = domain.day_range(date(2026, 12, 7), date(2026, 12, 7), BERLIN)
    assert start == datetime(2026, 12, 6, 23, 0, tzinfo=UTC)
    assert end - start == timedelta(days=1)


def test_local_today_crosses_midnight() -> None:
    assert domain.local_today(datetime(2026, 12, 9, 23, 30, tzinfo=UTC), BERLIN) == date(
        2026, 12, 10
    )


def test_tracked_seconds_by_goal_clips_and_counts_running() -> None:
    tasks = [task(1, goal_id=10), task(2)]
    entries = [
        TimeEntry(1, task_id=1, started_at=at(9), ended_at=at(10)),
        TimeEntry(2, task_id=2, started_at=at(10), ended_at=at(10, 30)),
        TimeEntry(3, task_id=1, started_at=at(23, day=7), ended_at=at(1)),  # starts before span
        TimeEntry(4, task_id=1, started_at=at(11), ended_at=None),  # running
    ]
    span = (at(0), at(0, day=9))
    totals = domain.tracked_seconds_by_goal(entries, tasks, span, now=at(11, 30))
    assert totals == {10: 3600 + 3600 + 1800, None: 1800}


def test_stalled_goals_and_progress() -> None:
    goals = [
        domain.Goal(i, f"g{i}", "", domain.GoalStatus.ACTIVE, None, "#000000", i) for i in (1, 2, 3)
    ]
    done = task(5, goal_id=1, status=TaskStatus.DONE, completed_at=at(9))
    completed = domain.completed_in([done, task(6, goal_id=2)], (at(0), at(0, day=9)))
    assert [g.id for g in domain.stalled_goals(goals, {3: 60.0}, completed)] == [2]
    progress = domain.goal_progress(1, [done, task(7, goal_id=1)], [])
    assert (progress.tasks_done, progress.tasks_total, progress.percent) == (1, 2, 50)


def test_sort_tasks_by_priority_then_position() -> None:
    tasks = [task(1, position=0), task(2, position=1, priority=Priority.HIGH), task(3, position=-1)]
    assert [t.id for t in domain.sort_tasks(tasks)] == [2, 3, 1]


def test_format_duration() -> None:
    assert domain.format_duration(0) == "0m"
    assert domain.format_duration(12 * 60) == "12m"
    assert domain.format_duration(3600 + 5 * 60) == "1h 05m"


def test_validation() -> None:
    assert domain.clean_title("  Ship  ") == "Ship"
    with pytest.raises(ValidationError):
        domain.clean_title("   ")
    with pytest.raises(ValidationError):
        domain.parse_day("10.12.2026")
    assert domain.parse_day("") is None
