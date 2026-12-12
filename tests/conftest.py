"""Shared fixtures: a migrated temporary database and a signed-up user."""

from __future__ import annotations

import socket
import sqlite3
import threading
import time
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path

import pytest
import uvicorn

from mountdone import db
from mountdone.app import create_app
from mountdone.auth import AuthService
from mountdone.config import Config
from mountdone.domain import User
from mountdone.planner import Planner
from mountdone.repository import Repository
from mountdone.web import actions

# Thursday 2026-12-10, 09:00 in Berlin.
FIXED_NOW = datetime(2026, 12, 10, 8, 0, tzinfo=UTC)
TIMEZONE = "Europe/Berlin"


class FakeClock:
    """Settable clock so tests control timer durations."""

    def __init__(self, now: datetime = FIXED_NOW) -> None:
        self.now = now

    def __call__(self) -> datetime:
        return self.now


@pytest.fixture(autouse=True)
def reset_rate_limit() -> None:
    """The login limiter is process-wide; without a reset, sign-ups add up across tests."""
    actions.login_limiter = actions.RateLimiter(actions.LOGIN_ATTEMPTS_PER_MINUTE, 60)


@pytest.fixture
def db_path(tmp_path: Path) -> str:
    path = str(tmp_path / "test.db")
    db.initialize(path)
    return path


@pytest.fixture
def conn(db_path: str) -> Iterator[sqlite3.Connection]:
    connection = db.connect(db_path)
    yield connection
    connection.close()


def make_user(conn: sqlite3.Connection, username: str) -> User:
    auth = AuthService(conn)
    token = auth.register(username, "password123", TIMEZONE)
    assert token is not None
    user = auth.user_for_session(token)
    assert user is not None
    return user


@pytest.fixture
def clock() -> FakeClock:
    return FakeClock()


@pytest.fixture
def planner(conn: sqlite3.Connection, clock: FakeClock) -> Planner:
    user = make_user(conn, "alice")
    return Planner(Repository(conn, user.id), user, clock)


STARTUP_TIMEOUT_S = 10


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


@pytest.fixture
def live_server(tmp_path: Path) -> Iterator[str]:
    """A real server on a free port, for MCP clients and browser tests."""
    port = _free_port()
    config = Config(
        "127.0.0.1", port, str(tmp_path / "live.db"), allow_registration=True, trust_proxy=False
    )
    server = uvicorn.Server(
        uvicorn.Config(create_app(config), host="127.0.0.1", port=port, log_level="warning")
    )
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    deadline = time.monotonic() + STARTUP_TIMEOUT_S
    while not server.started:
        if time.monotonic() > deadline:
            raise RuntimeError("server did not start")
        time.sleep(0.05)
    yield f"http://127.0.0.1:{port}"
    server.should_exit = True
    thread.join()
