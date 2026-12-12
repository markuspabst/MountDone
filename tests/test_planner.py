"""Planner use cases against a real SQLite database (integration)."""

from datetime import date, timedelta

import pytest

from mountdone import reports
from mountdone.domain import NotFoundError, Priority, TaskStatus, ValidationError
from mountdone.planner import Planner
from mountdone.repository import Repository
from tests.conftest import FakeClock, make_user

TODAY = date(2026, 12, 10)


def titles(tasks: list) -> list[str]:  # type: ignore[type-arg]
    return [t.title for t in tasks]


def test_today_report(planner: Planner) -> None:
    goal = planner.create_goal("Launch portal")
    planner.create_task("Spec", goal_id=goal, scheduled_date=TODAY, priority=Priority.HIGH)
    planner.create_task("Mail", scheduled_date=TODAY)
    planner.create_task("Old", scheduled_date=TODAY - timedelta(days=3))
    planner.create_task("Someday")

    report = reports.today_report(planner, planner.snapshot())
    assert report.today == TODAY
    assert titles(report.planned) == ["Spec", "Mail"]
    assert titles(report.overdue) == ["Old"]


def test_month_calendar_counts_open_tasks_per_day(planner: Planner) -> None:
    planner.create_task("a", scheduled_date=TODAY)
    planner.create_task("b", scheduled_date=TODAY)
    done = planner.create_task("done", scheduled_date=TODAY + timedelta(days=1))
    planner.set_done(done, done=True)
    planner.create_task("next month", scheduled_date=date(2027, 1, 2))
    planner.create_task("far", scheduled_date=date(2027, 3, 1))
    planner.create_task("Someday")

    calendar = reports.month_calendar(planner, planner.snapshot())
    assert calendar.today == TODAY
    assert calendar.open_counts == {TODAY: 2, date(2027, 1, 2): 1}


def test_move_task_between_days_and_before_other_tasks(planner: Planner) -> None:
    a = planner.create_task("a", scheduled_date=TODAY)
    b = planner.create_task("b", scheduled_date=TODAY)
    c = planner.create_task("c")
    planner.move_task(c, TODAY, before_task_id=b)
    planner.move_task(b, TODAY, before_task_id=a)
    day = [t for t in planner.repo.tasks() if t.scheduled_date == TODAY]
    assert titles(sorted(day, key=lambda t: t.position)) == ["b", "a", "c"]


def test_timer_tracks_time_and_completion_stops_it(planner: Planner, clock: FakeClock) -> None:
    goal = planner.create_goal("G")
    first = planner.create_task("first", goal_id=goal, scheduled_date=TODAY)
    second = planner.create_task("second", goal_id=goal, scheduled_date=TODAY)

    planner.start_timer(first)
    clock.now += timedelta(minutes=25)
    planner.start_timer(second)  # stops the first timer
    clock.now += timedelta(minutes=5)
    planner.set_done(second, done=True)

    assert planner.repo.running_entry() is None
    report = reports.today_report(planner, planner.snapshot())
    assert report.tracked_today == {goal: 30 * 60}
    assert titles(report.done_today) == ["second"]


def test_delete_goal_keeps_tasks_without_goal(planner: Planner) -> None:
    goal = planner.create_goal("G")
    planner.add_milestone(goal, "M")
    task = planner.create_task("t", goal_id=goal)
    planner.delete_goal(goal)
    assert planner.repo.task(task).goal_id is None
    assert planner.repo.milestones() == []


def test_week_report_and_review(planner: Planner, clock: FakeClock) -> None:
    active = planner.create_goal("Active")
    idle = planner.create_goal("Idle")
    task = planner.create_task("work", goal_id=active, scheduled_date=TODAY)
    planner.start_timer(task)
    clock.now += timedelta(hours=1)
    planner.set_done(task, done=True)
    planner.save_review(TODAY, "Good week", [idle])

    week = reports.week_report(planner, planner.snapshot(), planner.week_start())
    assert week.week_start == date(2026, 12, 7)
    assert week.tracked == {active: 3600}
    assert titles(week.completed) == ["work"]
    assert [g.id for g in week.stalled] == [idle]
    assert week.review is not None
    assert week.review.next_week_focus == [idle]


def test_validation_errors(planner: Planner) -> None:
    with pytest.raises(ValidationError):
        planner.create_task("x", goal_id=999)
    with pytest.raises(ValidationError):
        planner.create_task("x", estimate_minutes=0)
    with pytest.raises(NotFoundError):
        planner.set_done(999, done=True)


def test_users_cannot_touch_each_others_data(planner: Planner, clock: FakeClock) -> None:
    goal = planner.create_goal("alice goal")
    task = planner.create_task("alice task", goal_id=goal)

    conn = planner.repo._conn  # same database, different user
    bob = make_user(conn, "bob")
    bob_planner = Planner(Repository(conn, bob.id), bob, clock)

    assert bob_planner.snapshot().tasks == []
    with pytest.raises(NotFoundError):
        bob_planner.set_done(task, done=True)
    with pytest.raises(NotFoundError):
        bob_planner.delete_goal(goal)
    with pytest.raises(ValidationError):
        bob_planner.create_task("steal", goal_id=goal)
    assert planner.repo.task(task).status == TaskStatus.TODO
