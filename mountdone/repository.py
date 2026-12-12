"""SQL access to planning data. Every query is scoped to one user."""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import date, datetime, time
from typing import Any

from mountdone import db
from mountdone.domain import (
    Goal,
    GoalStatus,
    Milestone,
    NotFoundError,
    Priority,
    Task,
    TaskStatus,
    TimeEntry,
    WeeklyReview,
)


def _dt(value: str | None) -> datetime | None:
    return None if value is None else datetime.fromisoformat(value)


def _day(value: str | None) -> date | None:
    return None if value is None else date.fromisoformat(value)


def _time(value: str | None) -> time | None:
    return None if value is None else time.fromisoformat(value)


def _iso(value: date | datetime | time | None) -> str | None:
    return None if value is None else value.isoformat()


def _goal(row: sqlite3.Row) -> Goal:
    return Goal(
        id=row["id"],
        title=row["title"],
        description=row["description"],
        status=GoalStatus(row["status"]),
        target_date=_day(row["target_date"]),
        color=row["color"],
        position=row["position"],
    )


def _milestone(row: sqlite3.Row) -> Milestone:
    return Milestone(
        id=row["id"],
        goal_id=row["goal_id"],
        title=row["title"],
        done=bool(row["done"]),
        position=row["position"],
    )


def _task(row: sqlite3.Row) -> Task:
    return Task(
        id=row["id"],
        title=row["title"],
        notes=row["notes"],
        goal_id=row["goal_id"],
        status=TaskStatus(row["status"]),
        priority=Priority(row["priority"]),
        scheduled_date=_day(row["scheduled_date"]),
        estimate_minutes=row["estimate_minutes"],
        position=row["position"],
        completed_at=_dt(row["completed_at"]),
        scheduled_time=_time(row["scheduled_time"]),
    )


def _entry(row: sqlite3.Row) -> TimeEntry:
    started_at = _dt(row["started_at"])
    assert started_at is not None
    return TimeEntry(
        id=row["id"], task_id=row["task_id"], started_at=started_at, ended_at=_dt(row["ended_at"])
    )


# Columns callers may update; guards the dynamic UPDATE statements below.
GOAL_FIELDS = frozenset({"title", "description", "status", "target_date", "color", "position"})
TASK_FIELDS = frozenset(
    {
        "title",
        "notes",
        "goal_id",
        "status",
        "priority",
        "scheduled_date",
        "scheduled_time",
        "estimate_minutes",
        "position",
        "completed_at",
    }
)
MILESTONE_FIELDS = frozenset({"title", "done"})


def _encode(value: Any) -> Any:
    if isinstance(value, date | datetime | time):
        return value.isoformat()
    if isinstance(value, bool):
        return int(value)
    return value


class Repository:
    """Data access for one user. Not thread-safe; use one instance per request."""

    def __init__(self, conn: sqlite3.Connection, user_id: int) -> None:
        self._conn = conn
        self._user_id = user_id

    @contextmanager
    def transaction(self) -> Iterator[None]:
        with db.transaction(self._conn):
            yield

    # Goals

    def goals(self) -> list[Goal]:
        rows = self._conn.execute(
            "SELECT * FROM goals WHERE user_id = ? ORDER BY position, id", (self._user_id,)
        )
        return [_goal(r) for r in rows]

    def goal(self, goal_id: int) -> Goal:
        row = self._conn.execute(
            "SELECT * FROM goals WHERE id = ? AND user_id = ?", (goal_id, self._user_id)
        ).fetchone()
        if row is None:
            raise NotFoundError(f"Goal {goal_id} not found")
        return _goal(row)

    def insert_goal(
        self, title: str, description: str, target_date: date | None, color: str
    ) -> int:
        cursor = self._conn.execute(
            """INSERT INTO goals (user_id, title, description, status, target_date, color, position)
               VALUES (?, ?, ?, ?, ?, ?,
                       (SELECT COALESCE(MAX(position), -1) + 1 FROM goals WHERE user_id = ?))""",
            (
                self._user_id,
                title,
                description,
                GoalStatus.ACTIVE,
                _iso(target_date),
                color,
                self._user_id,
            ),
        )
        return int(cursor.lastrowid or 0)

    def update_goal(self, goal_id: int, **values: Any) -> None:
        self._update("goals", GOAL_FIELDS, goal_id, values)

    def delete_goal(self, goal_id: int) -> None:
        self._delete("goals", goal_id)

    def goal_count(self) -> int:
        row = self._conn.execute("SELECT COUNT(*) FROM goals WHERE user_id = ?", (self._user_id,))
        return int(row.fetchone()[0])

    # Milestones

    def milestones(self, goal_id: int | None = None) -> list[Milestone]:
        sql = "SELECT * FROM milestones WHERE user_id = ?"
        params: tuple[Any, ...] = (self._user_id,)
        if goal_id is not None:
            sql += " AND goal_id = ?"
            params += (goal_id,)
        rows = self._conn.execute(sql + " ORDER BY position, id", params)
        return [_milestone(r) for r in rows]

    def insert_milestone(self, goal_id: int, title: str) -> int:
        self.goal(goal_id)  # ownership check
        cursor = self._conn.execute(
            """INSERT INTO milestones (user_id, goal_id, title, position)
               VALUES (?, ?, ?, (SELECT COALESCE(MAX(position), -1) + 1 FROM milestones
                                 WHERE goal_id = ?))""",
            (self._user_id, goal_id, title, goal_id),
        )
        return int(cursor.lastrowid or 0)

    def update_milestone(self, milestone_id: int, **values: Any) -> None:
        self._update("milestones", MILESTONE_FIELDS, milestone_id, values)

    def delete_milestone(self, milestone_id: int) -> None:
        self._delete("milestones", milestone_id)

    # Tasks

    def tasks(self) -> list[Task]:
        rows = self._conn.execute(
            "SELECT * FROM tasks WHERE user_id = ? ORDER BY position, id", (self._user_id,)
        )
        return [_task(r) for r in rows]

    def task(self, task_id: int) -> Task:
        row = self._conn.execute(
            "SELECT * FROM tasks WHERE id = ? AND user_id = ?", (task_id, self._user_id)
        ).fetchone()
        if row is None:
            raise NotFoundError(f"Task {task_id} not found")
        return _task(row)

    def insert_task(
        self,
        *,
        title: str,
        notes: str,
        goal_id: int | None,
        priority: Priority,
        scheduled_date: date | None,
        scheduled_time: time | None,
        estimate_minutes: int | None,
        position: float,
    ) -> int:
        cursor = self._conn.execute(
            """INSERT INTO tasks (user_id, goal_id, title, notes, status, priority, scheduled_date,
                                  scheduled_time, estimate_minutes, position)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                self._user_id,
                goal_id,
                title,
                notes,
                TaskStatus.TODO,
                priority,
                _iso(scheduled_date),
                _iso(scheduled_time),
                estimate_minutes,
                position,
            ),
        )
        return int(cursor.lastrowid or 0)

    def update_task(self, task_id: int, **values: Any) -> None:
        self._update("tasks", TASK_FIELDS, task_id, values)

    def delete_task(self, task_id: int) -> None:
        self._delete("tasks", task_id)

    # Time entries

    def time_entries(self) -> list[TimeEntry]:
        rows = self._conn.execute(
            "SELECT * FROM time_entries WHERE user_id = ? ORDER BY started_at", (self._user_id,)
        )
        return [_entry(r) for r in rows]

    def running_entry(self) -> TimeEntry | None:
        row = self._conn.execute(
            "SELECT * FROM time_entries WHERE user_id = ? AND ended_at IS NULL", (self._user_id,)
        ).fetchone()
        return None if row is None else _entry(row)

    def insert_entry(self, task_id: int, started_at: datetime) -> None:
        self._conn.execute(
            "INSERT INTO time_entries (user_id, task_id, started_at) VALUES (?, ?, ?)",
            (self._user_id, task_id, started_at.isoformat()),
        )

    def insert_finished_entry(self, task_id: int, started_at: datetime, ended_at: datetime) -> None:
        self._conn.execute(
            """INSERT INTO time_entries (user_id, task_id, started_at, ended_at)
               VALUES (?, ?, ?, ?)""",
            (self._user_id, task_id, started_at.isoformat(), ended_at.isoformat()),
        )

    def stop_running_entry(self, ended_at: datetime) -> None:
        self._conn.execute(
            "UPDATE time_entries SET ended_at = ? WHERE user_id = ? AND ended_at IS NULL",
            (ended_at.isoformat(), self._user_id),
        )

    # Weekly reviews

    def review(self, week_start: date) -> WeeklyReview | None:
        row = self._conn.execute(
            "SELECT * FROM weekly_reviews WHERE user_id = ? AND week_start = ?",
            (self._user_id, week_start.isoformat()),
        ).fetchone()
        if row is None:
            return None
        return WeeklyReview(
            week_start=week_start,
            reflection=row["reflection"],
            next_week_focus=json.loads(row["next_week_focus"]),
        )

    def reviews(self) -> list[WeeklyReview]:
        rows = self._conn.execute(
            "SELECT * FROM weekly_reviews WHERE user_id = ? ORDER BY week_start", (self._user_id,)
        )
        return [
            WeeklyReview(
                week_start=date.fromisoformat(r["week_start"]),
                reflection=r["reflection"],
                next_week_focus=json.loads(r["next_week_focus"]),
            )
            for r in rows
        ]

    def save_review(self, review: WeeklyReview) -> None:
        self._conn.execute(
            """INSERT INTO weekly_reviews (user_id, week_start, reflection, next_week_focus)
               VALUES (?, ?, ?, ?)
               ON CONFLICT (user_id, week_start)
               DO UPDATE SET reflection = excluded.reflection,
                             next_week_focus = excluded.next_week_focus""",
            (
                self._user_id,
                review.week_start.isoformat(),
                review.reflection,
                json.dumps(review.next_week_focus),
            ),
        )

    # Helpers

    def _update(
        self, table: str, allowed: frozenset[str], row_id: int, values: dict[str, Any]
    ) -> None:
        unknown = set(values) - allowed
        if unknown:
            raise ValueError(f"Cannot update {table}.{sorted(unknown)}")
        if not values:
            return
        assignments = ", ".join(f"{column} = ?" for column in values)
        cursor = self._conn.execute(
            f"UPDATE {table} SET {assignments} WHERE id = ? AND user_id = ?",
            (*(_encode(v) for v in values.values()), row_id, self._user_id),
        )
        if cursor.rowcount == 0:
            raise NotFoundError(f"{table[:-1].capitalize()} {row_id} not found")

    def _delete(self, table: str, row_id: int) -> None:
        cursor = self._conn.execute(
            f"DELETE FROM {table} WHERE id = ? AND user_id = ?", (row_id, self._user_id)
        )
        if cursor.rowcount == 0:
            raise NotFoundError(f"{table[:-1].capitalize()} {row_id} not found")
