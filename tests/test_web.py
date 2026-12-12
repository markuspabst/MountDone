"""HTTP-level tests of pages and form actions."""

from __future__ import annotations

import re
from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from mountdone.app import create_app
from mountdone.config import Config
from mountdone.web import actions

PASSWORD = "correct horse battery"


def make_config(tmp_path: Path, *, allow_registration: bool = True) -> Config:
    return Config(
        host="127.0.0.1",
        port=0,
        database_path=str(tmp_path / "web.db"),
        allow_registration=allow_registration,
        trust_proxy=False,
    )


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    with TestClient(create_app(make_config(tmp_path))) as test_client:
        yield test_client


def register(client: TestClient, username: str = "alice") -> None:
    response = client.post(
        "/register", data={"username": username, "password": PASSWORD, "timezone": "Europe/Berlin"}
    )
    assert response.status_code == 200, response.text
    assert "Today" in response.text


def test_pages_require_login(client: TestClient) -> None:
    response = client.get("/", follow_redirects=False)
    assert response.status_code == 303
    assert response.headers["location"] == "/login"


def test_login_flow(client: TestClient) -> None:
    register(client)
    client.post("/logout")
    assert client.get("/", follow_redirects=False).status_code == 303

    wrong = client.post("/login", data={"username": "alice", "password": "nope-nope"})
    assert wrong.status_code == 400
    assert "Invalid username or password" in wrong.text

    ok = client.post("/login", data={"username": "alice", "password": PASSWORD})
    assert ok.status_code == 200
    assert "Planned for today" in ok.text


def test_settings_link_is_account_row_at_sidebar_bottom(client: TestClient) -> None:
    register(client)
    html = client.get("/").text
    account_link = r'<a href="/settings" class="nav-link account[^"]*"[^>]*>(.*?)</a>'
    account = re.search(account_link, html, re.S)
    assert account is not None
    assert "alice" in account.group(1)
    assert html.index("sidebar-footer") < account.start() < html.index("</nav>")
    assert "account active" in client.get("/settings").text


def test_today_day_view_shows_timed_tasks(client: TestClient) -> None:
    register(client)
    today = re.search(r'data-day="([0-9-]+)"', client.get("/").text)
    assert today is not None
    client.post(
        "/tasks",
        data={"title": "Standup", "scheduled_date": today[1], "scheduled_time": "09:30"},
    )
    client.post("/tasks", data={"title": "Untimed", "scheduled_date": today[1]})

    html = client.get("/").text
    blocks = re.findall(r'class="dayview-block[^"]*".*?</a>', html, re.S)
    assert len(blocks) == 1
    assert "09:30 \u2013 10:00" in blocks[0] and "Standup" in blocks[0]
    assert f'href="/tasks/new?date={today[1]}&amp;time=10:00&amp;next=/"' in html


def test_timer_started_from_today_returns_to_today(client: TestClient) -> None:
    register(client)
    today = re.search(r'data-day="([0-9-]+)"', client.get("/").text)
    assert today is not None
    client.post("/tasks", data={"title": "Spec", "scheduled_date": today[1]})
    response = client.post("/tasks/1/timer", data={"next": "/"}, follow_redirects=False)
    assert response.headers["location"] == "/"
    assert 'aria-label="Pause timer"' in client.get("/").text
    without_next = client.post("/tasks/1/timer", follow_redirects=False)
    assert without_next.headers["location"] == "/focus/1"


def test_schedule_endpoint_sets_time_and_reports_errors_as_json(client: TestClient) -> None:
    register(client)
    client.post("/tasks", data={"title": "Backlog task"})

    bad = client.post(
        "/tasks/1/schedule", data={"scheduled_date": "2026-12-10", "scheduled_time": "9h"}
    )
    assert bad.status_code == 400
    assert "HH:MM" in bad.json()["error"]

    ok = client.post(
        "/tasks/1/schedule", data={"scheduled_date": "2026-12-10", "scheduled_time": "14:00"}
    )
    assert ok.status_code == 204
    assert 'name="scheduled_time" value="14:00"' in client.get("/tasks/1").text


def test_registration_can_be_disabled(tmp_path: Path) -> None:
    with TestClient(create_app(make_config(tmp_path, allow_registration=False))) as c:
        assert "Create an account" not in c.get("/login").text
        response = c.post("/register", data={"username": "bob", "password": PASSWORD})
        assert response.status_code == 400
        assert "disabled" in response.text


def test_login_rate_limit(client: TestClient) -> None:
    register(client)
    for _ in range(actions.LOGIN_ATTEMPTS_PER_MINUTE):
        client.post("/login", data={"username": "alice", "password": "wrong-password"})
    blocked = client.post("/login", data={"username": "alice", "password": PASSWORD})
    assert "Too many attempts" in blocked.text


def test_all_pages_render(client: TestClient) -> None:
    register(client)
    client.post("/goals", data={"title": "Launch portal"})
    client.post("/tasks", data={"title": "Spec", "goal_id": "1", "scheduled_date": ""})
    for path in [
        "/",
        "/week",
        "/goals",
        "/goals/1",
        "/tasks/new",
        "/tasks/1",
        "/focus",
        "/focus/1",
        "/review",
        "/settings",
    ]:
        response = client.get(path)
        assert response.status_code == 200, path


def test_plan_focus_and_review(client: TestClient) -> None:
    register(client)
    client.post("/goals", data={"title": "Launch portal"})
    today = re.search(r'name="scheduled_date" value="([\d-]+)"', client.get("/").text)
    assert today is not None
    client.post("/tasks", data={"title": "Write spec", "goal_id": "1", "scheduled_date": today[1]})
    assert "Write spec" in client.get("/").text

    focus = client.post("/tasks/1/timer")
    assert "Pause" in focus.text
    done = client.post("/tasks/1/done", data={"done": "true", "next": "/focus"})
    assert "Nothing to focus on" in done.text

    review = client.post(
        "/review", data={"week_start": today[1], "reflection": "Shipped it", "focus": ["1"]}
    )
    assert "Shipped it" in review.text
    assert "Write spec" in review.text


def test_week_move_endpoint(client: TestClient) -> None:
    register(client)
    client.post("/tasks", data={"title": "a"})
    client.post("/tasks", data={"title": "b"})
    assert (
        client.post("/tasks/2/move", data={"scheduled_date": "", "before": "1"}).status_code == 204
    )
    week = client.get("/week").text
    assert week.index(">b</a>") < week.index(">a</a>")


def test_cross_origin_post_is_blocked(client: TestClient) -> None:
    register(client)
    response = client.post(
        "/tasks", data={"title": "evil"}, headers={"origin": "https://evil.example"}
    )
    assert response.status_code == 403


def test_users_are_isolated(client: TestClient, tmp_path: Path) -> None:
    register(client, "alice")
    client.post("/tasks", data={"title": "alice secret"})
    client.post("/logout")
    register(client, "bob")
    assert "alice secret" not in client.get("/week").text
    assert client.get("/tasks/1").status_code == 404
    assert client.post("/tasks/1/done", data={"done": "true"}).status_code == 404


def test_next_parameter_cannot_inject_links(client: TestClient) -> None:
    register(client)
    page = client.get("/tasks/new", params={"next": "javascript:alert(1)"}).text
    assert "javascript:alert" not in page
    redirect = client.post(
        "/tasks", data={"title": "x", "next": "https://evil.example"}, follow_redirects=False
    )
    assert redirect.headers["location"] == "/"


def test_agent_token_is_shown_once_and_revocable(client: TestClient) -> None:
    register(client)
    created = client.post("/tokens", data={"name": "Claude"})
    token = re.search(r"Bearer (mdt_[\w-]+)", created.text)
    assert token is not None
    assert token[1] not in client.get("/settings").text
    client.post("/tokens/1/delete")
    assert "Revoke" not in client.get("/settings").text


def test_export_import_roundtrip(client: TestClient) -> None:
    register(client)
    client.post("/goals", data={"title": "G"})
    client.post("/goals/1/milestones", data={"title": "M"})
    client.post("/tasks", data={"title": "T", "goal_id": "1"})
    client.post(
        "/tasks", data={"title": "Timed", "scheduled_date": "2026-12-10", "scheduled_time": "08:15"}
    )
    exported = client.get("/export")
    assert exported.status_code == 200
    client.post("/logout")
    register(client, "bob")
    client.post("/import", files={"file": ("backup.json", exported.content, "application/json")})
    goals = client.get("/goals").text
    assert ">G</strong>" in goals
    assert "1/1 milestones" not in goals and "0/1 milestones" in goals
    assert 'name="scheduled_time" value="08:15"' in client.get("/tasks/4").text


def test_import_rejects_foreign_files(client: TestClient) -> None:
    register(client)
    response = client.post(
        "/import", files={"file": ("x.json", b'{"hello": 1}', "application/json")}
    )
    assert response.status_code == 400
    assert "Not a MountDone backup" in response.text
