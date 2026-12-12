"""JSON export and import of one user's data."""

from __future__ import annotations

from datetime import date, datetime, time
from typing import Any

from mountdone import domain
from mountdone.domain import GoalStatus, Priority, TaskStatus, ValidationError
from mountdone.planner import Planner

FORMAT = "mountdone-backup"
VERSION = 2


def export_data(planner: Planner) -> dict[str, Any]:
    snap = planner.snapshot()
    return {
        "format": FORMAT,
        "version": VERSION,
        "exported_at": planner.now().isoformat(),
        "goals": [
            {
                "id": g.id,
                "title": g.title,
                "description": g.description,
                "status": g.status,
                "target_date": _iso(g.target_date),
                "color": g.color,
                "milestones": [
                    {"title": m.title, "done": m.done} for m in snap.milestones if m.goal_id == g.id
                ],
            }
            for g in snap.goals
        ],
        "tasks": [
            {
                "id": t.id,
                "title": t.title,
                "notes": t.notes,
                "goal_id": t.goal_id,
                "status": t.status,
                "priority": t.priority,
                "scheduled_date": _iso(t.scheduled_date),
                "scheduled_time": _iso(t.scheduled_time),
                "estimate_minutes": t.estimate_minutes,
                "position": t.position,
                "completed_at": _iso(t.completed_at),
            }
            for t in snap.tasks
        ],
        "time_entries": [
            {
                "task_id": e.task_id,
                "started_at": e.started_at.isoformat(),
                "ended_at": _iso(e.ended_at),
            }
            for e in snap.entries
        ],
        "reviews": [
            {
                "week_start": r.week_start.isoformat(),
                "reflection": r.reflection,
                "next_week_focus": r.next_week_focus,
            }
            for r in planner.repo.reviews()
        ],
    }


def import_data(planner: Planner, data: Any) -> int:
    """Adds the backup's records to the user's data (ids are remapped). Returns records added.

    Runs inside the caller's transaction so a broken file adds nothing.
    """
    if not isinstance(data, dict) or data.get("format") != FORMAT or data.get("version") != VERSION:
        raise ValidationError("Not a MountDone backup file (version 2)")
    try:
        return _import(planner, data)
    except (KeyError, TypeError, ValueError) as error:
        raise ValidationError(f"Backup file is damaged: {error}") from error


def _import(planner: Planner, data: dict[str, Any]) -> int:
    repo = planner.repo
    count = 0
    goal_ids: dict[int, int] = {}
    for g in data["goals"]:
        new_id = planner.create_goal(
            g["title"], g["description"], domain.parse_day(g["target_date"])
        )
        planner.update_goal(new_id, status=GoalStatus(g["status"]), color=g["color"])
        for m in g["milestones"]:
            planner.update_milestone(
                planner.add_milestone(new_id, m["title"]), done=bool(m["done"])
            )
        goal_ids[g["id"]] = new_id
        count += 1

    task_ids: dict[int, int] = {}
    for t in data["tasks"]:
        new_id = planner.create_task(
            t["title"],
            goal_id=goal_ids.get(t["goal_id"]) if t["goal_id"] is not None else None,
            scheduled_date=domain.parse_day(t["scheduled_date"]),
            # Absent in exports made before tasks had times.
            scheduled_time=domain.parse_time(t.get("scheduled_time")),
            priority=Priority(t["priority"]),
            estimate_minutes=t["estimate_minutes"],
            notes=t["notes"],
        )
        repo.update_task(
            new_id,
            status=TaskStatus(t["status"]),
            completed_at=_datetime(t["completed_at"]),
            position=float(t["position"]),
        )
        task_ids[t["id"]] = new_id
        count += 1

    for e in data["time_entries"]:
        ended_at = _datetime(e["ended_at"])
        if ended_at is None or e["task_id"] not in task_ids:
            continue  # never import a running timer or time for unknown tasks
        repo.insert_finished_entry(task_ids[e["task_id"]], _required(e["started_at"]), ended_at)
        count += 1

    for r in data["reviews"]:
        planner.save_review(
            date.fromisoformat(r["week_start"]),
            r["reflection"],
            [goal_ids[g] for g in r["next_week_focus"] if g in goal_ids],
        )
        count += 1
    return count


def _iso(value: date | datetime | time | None) -> str | None:
    return None if value is None else value.isoformat()


def _datetime(value: str | None) -> datetime | None:
    return None if value is None else _required(value)


def _required(value: str) -> datetime:
    parsed = datetime.fromisoformat(value)
    if parsed.tzinfo is None:
        raise ValueError(f"timestamp without time zone: {value}")
    return parsed
