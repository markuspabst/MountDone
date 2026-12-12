"""SQLite connection handling and schema migrations."""

from __future__ import annotations

import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass


@dataclass(frozen=True)
class Migration:
    version: int
    up: str
    down: str


# Applied in order. Never edit an applied migration; append a new one.
MIGRATIONS: tuple[Migration, ...] = (
    Migration(
        version=1,
        up="""
            CREATE TABLE users (
                id INTEGER PRIMARY KEY,
                username TEXT NOT NULL UNIQUE COLLATE NOCASE,
                password_hash TEXT NOT NULL,
                timezone TEXT NOT NULL DEFAULT 'UTC',
                week_start INTEGER NOT NULL DEFAULT 0,
                theme TEXT NOT NULL DEFAULT 'system',
                created_at TEXT NOT NULL
            );
            CREATE TABLE sessions (
                token_hash TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                created_at TEXT NOT NULL,
                expires_at TEXT NOT NULL
            );
            CREATE TABLE api_tokens (
                id INTEGER PRIMARY KEY,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                name TEXT NOT NULL,
                token_hash TEXT NOT NULL UNIQUE,
                created_at TEXT NOT NULL,
                last_used_at TEXT
            );
            CREATE TABLE goals (
                id INTEGER PRIMARY KEY,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                title TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL,
                target_date TEXT,
                color TEXT NOT NULL,
                position INTEGER NOT NULL
            );
            CREATE TABLE milestones (
                id INTEGER PRIMARY KEY,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                goal_id INTEGER NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
                title TEXT NOT NULL,
                done INTEGER NOT NULL DEFAULT 0,
                position INTEGER NOT NULL
            );
            CREATE TABLE tasks (
                id INTEGER PRIMARY KEY,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                goal_id INTEGER REFERENCES goals(id) ON DELETE SET NULL,
                title TEXT NOT NULL,
                notes TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL,
                priority TEXT NOT NULL,
                scheduled_date TEXT,
                estimate_minutes INTEGER,
                position REAL NOT NULL,
                completed_at TEXT
            );
            CREATE TABLE time_entries (
                id INTEGER PRIMARY KEY,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                task_id INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
                started_at TEXT NOT NULL,
                ended_at TEXT
            );
            CREATE TABLE weekly_reviews (
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                week_start TEXT NOT NULL,
                reflection TEXT NOT NULL,
                next_week_focus TEXT NOT NULL,
                PRIMARY KEY (user_id, week_start)
            );
            CREATE INDEX tasks_user_date ON tasks (user_id, scheduled_date);
            CREATE INDEX time_entries_user_started ON time_entries (user_id, started_at);
            CREATE UNIQUE INDEX time_entries_one_running ON time_entries (user_id)
                WHERE ended_at IS NULL;
        """,
        down="""
            DROP TABLE weekly_reviews;
            DROP TABLE time_entries;
            DROP TABLE tasks;
            DROP TABLE milestones;
            DROP TABLE goals;
            DROP TABLE api_tokens;
            DROP TABLE sessions;
            DROP TABLE users;
        """,
    ),
    Migration(
        version=2,
        up="ALTER TABLE tasks ADD COLUMN scheduled_time TEXT",
        down="ALTER TABLE tasks DROP COLUMN scheduled_time",
    ),
)

LATEST_VERSION = MIGRATIONS[-1].version


def connect(path: str) -> sqlite3.Connection:
    """Opens a connection. Each request uses its own connection; never share one across threads."""
    conn = sqlite3.connect(path, check_same_thread=False, autocommit=True)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 5000")
    return conn


@contextmanager
def transaction(conn: sqlite3.Connection) -> Iterator[None]:
    """IMMEDIATE transaction; rolls back if the block raises."""
    conn.execute("BEGIN IMMEDIATE")
    try:
        yield
    except BaseException:
        conn.execute("ROLLBACK")
        raise
    conn.execute("COMMIT")


def initialize(path: str) -> None:
    """Enables WAL and migrates the schema to the latest version. Call once at startup."""
    conn = connect(path)
    try:
        conn.execute("PRAGMA journal_mode = WAL")
        migrate(conn, LATEST_VERSION)
    finally:
        conn.close()


def migrate(conn: sqlite3.Connection, target: int) -> None:
    """Moves the schema up or down to `target` (0 = empty)."""
    version: int = conn.execute("PRAGMA user_version").fetchone()[0]
    while version < target:
        migration = MIGRATIONS[version]
        with transaction(conn):
            _run_script(conn, migration.up)
            conn.execute(f"PRAGMA user_version = {migration.version}")
        version = migration.version
    while version > target:
        migration = MIGRATIONS[version - 1]
        with transaction(conn):
            _run_script(conn, migration.down)
            conn.execute(f"PRAGMA user_version = {migration.version - 1}")
        version = migration.version - 1


def _run_script(conn: sqlite3.Connection, script: str) -> None:
    """Runs each statement inside the current transaction (`executescript` would commit first)."""
    for statement in script.split(";"):
        if statement.strip():
            conn.execute(statement)
