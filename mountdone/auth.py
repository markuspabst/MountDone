"""Accounts, browser sessions, agent API tokens and login rate limiting."""

from __future__ import annotations

import base64
import hashlib
import hmac
import re
import secrets
import sqlite3
import threading
import time
from dataclasses import dataclass
from datetime import datetime, timedelta
from zoneinfo import available_timezones

from mountdone.domain import Theme, User, ValidationError, WeekStart, utc_now

SESSION_LIFETIME = timedelta(days=90)
TOKEN_BYTES = 32
API_TOKEN_PREFIX = "mdt_"  # distinguishes agent tokens from session tokens
MAX_TOKEN_NAME = 100

USERNAME_PATTERN = re.compile(r"^[A-Za-z0-9_.-]{3,64}$")
MIN_PASSWORD_LENGTH = 8
MAX_PASSWORD_LENGTH = 256

# scrypt parameters (N=2^14, r=8, p=1) match common interactive-login recommendations.
SCRYPT_N = 2**14
SCRYPT_R = 8
SCRYPT_P = 1
SCRYPT_KEY_BYTES = 64
SALT_BYTES = 16
HASH_SCHEME = "scrypt"


@dataclass(frozen=True)
class ApiToken:
    id: int
    name: str
    created_at: datetime
    last_used_at: datetime | None


def hash_password(password: str) -> str:
    """Format: `scrypt$<salt b64>$<key b64>`."""
    salt = secrets.token_bytes(SALT_BYTES)
    key = _scrypt(password, salt)
    return "$".join((HASH_SCHEME, base64.b64encode(salt).decode(), base64.b64encode(key).decode()))


def verify_password(password: str, stored: str) -> bool:
    scheme, salt_b64, key_b64 = stored.split("$")
    if scheme != HASH_SCHEME:
        raise ValueError(f"Unsupported password hash scheme '{scheme}'")
    expected = base64.b64decode(key_b64)
    return hmac.compare_digest(_scrypt(password, base64.b64decode(salt_b64)), expected)


def _scrypt(password: str, salt: bytes) -> bytes:
    return hashlib.scrypt(
        password.encode(), salt=salt, n=SCRYPT_N, r=SCRYPT_R, p=SCRYPT_P, dklen=SCRYPT_KEY_BYTES
    )


# Used to equalize login timing when the username does not exist.
_DUMMY_HASH = hash_password("dummy-password-for-timing")


def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def validate_credentials(username: str, password: str) -> tuple[str, str]:
    username = username.strip()
    if not USERNAME_PATTERN.match(username):
        raise ValidationError("Username: 3 to 64 letters, digits, '.', '_' or '-'")
    if not MIN_PASSWORD_LENGTH <= len(password) <= MAX_PASSWORD_LENGTH:
        raise ValidationError(f"Password must be at least {MIN_PASSWORD_LENGTH} characters")
    return username, password


def clean_timezone(name: str) -> str:
    """Falls back to UTC for unknown zones (e.g. an old browser); never trusts raw input."""
    return name if name in available_timezones() else "UTC"


def _user(row: sqlite3.Row) -> User:
    return User(
        id=row["id"],
        username=row["username"],
        timezone=row["timezone"],
        week_start=WeekStart(row["week_start"]),
        theme=Theme(row["theme"]),
    )


class AuthService:
    """Account and credential operations. One instance per request; not thread-safe."""

    def __init__(self, conn: sqlite3.Connection) -> None:
        self._conn = conn

    def register(self, username: str, password: str, timezone: str) -> str | None:
        """Creates an account and returns a session token, or None if the name is taken."""
        username, password = validate_credentials(username, password)
        cursor = self._conn.execute(
            """INSERT INTO users (username, password_hash, timezone, created_at)
               VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING""",
            (username, hash_password(password), clean_timezone(timezone), utc_now().isoformat()),
        )
        if cursor.rowcount == 0:
            return None
        return self._open_session(int(cursor.lastrowid or 0))

    def login(self, username: str, password: str, timezone: str) -> str | None:
        """Returns a session token, or None for unknown user / wrong password."""
        row = self._conn.execute(
            "SELECT id, password_hash FROM users WHERE username = ?", (username.strip(),)
        ).fetchone()
        if row is None:
            verify_password(password, _DUMMY_HASH)
            return None
        if not verify_password(password, row["password_hash"]):
            return None
        # Keep "today" correct when the user travels or changes devices.
        self._conn.execute(
            "UPDATE users SET timezone = ? WHERE id = ?", (clean_timezone(timezone), row["id"])
        )
        return self._open_session(row["id"])

    def user_for_session(self, token: str) -> User | None:
        row = self._conn.execute(
            """SELECT users.* FROM sessions JOIN users ON users.id = sessions.user_id
               WHERE sessions.token_hash = ? AND sessions.expires_at > ?""",
            (_hash_token(token), utc_now().isoformat()),
        ).fetchone()
        return None if row is None else _user(row)

    def user_for_api_token(self, token: str) -> User | None:
        if not token.startswith(API_TOKEN_PREFIX):
            return None
        row = self._conn.execute(
            """UPDATE api_tokens SET last_used_at = ? WHERE token_hash = ?
               RETURNING user_id""",
            (utc_now().isoformat(), _hash_token(token)),
        ).fetchone()
        if row is None:
            return None
        return _user(self._conn.execute("SELECT * FROM users WHERE id = ?", (row[0],)).fetchone())

    def logout(self, token: str) -> None:
        self._conn.execute("DELETE FROM sessions WHERE token_hash = ?", (_hash_token(token),))

    def update_preferences(
        self, user_id: int, *, week_start: WeekStart, theme: Theme, timezone: str
    ) -> None:
        self._conn.execute(
            "UPDATE users SET week_start = ?, theme = ?, timezone = ? WHERE id = ?",
            (int(week_start), theme, clean_timezone(timezone), user_id),
        )

    def create_api_token(self, user_id: int, name: str) -> tuple[ApiToken, str]:
        """Returns the token record and the plain token (shown to the user once)."""
        name = name.strip()
        if not 0 < len(name) <= MAX_TOKEN_NAME:
            raise ValidationError(f"Token name must be 1 to {MAX_TOKEN_NAME} characters")
        token = API_TOKEN_PREFIX + secrets.token_urlsafe(TOKEN_BYTES)
        now = utc_now()
        cursor = self._conn.execute(
            """INSERT INTO api_tokens (user_id, name, token_hash, created_at)
               VALUES (?, ?, ?, ?)""",
            (user_id, name, _hash_token(token), now.isoformat()),
        )
        return ApiToken(int(cursor.lastrowid or 0), name, now, None), token

    def api_tokens(self, user_id: int) -> list[ApiToken]:
        rows = self._conn.execute(
            "SELECT * FROM api_tokens WHERE user_id = ? ORDER BY id", (user_id,)
        )
        return [
            ApiToken(
                id=r["id"],
                name=r["name"],
                created_at=datetime.fromisoformat(r["created_at"]),
                last_used_at=None
                if r["last_used_at"] is None
                else datetime.fromisoformat(r["last_used_at"]),
            )
            for r in rows
        ]

    def revoke_api_token(self, user_id: int, token_id: int) -> bool:
        cursor = self._conn.execute(
            "DELETE FROM api_tokens WHERE id = ? AND user_id = ?", (token_id, user_id)
        )
        return cursor.rowcount > 0

    def _open_session(self, user_id: int) -> str:
        now = utc_now()
        self._conn.execute("DELETE FROM sessions WHERE expires_at <= ?", (now.isoformat(),))
        token = secrets.token_urlsafe(TOKEN_BYTES)
        self._conn.execute(
            """INSERT INTO sessions (token_hash, user_id, created_at, expires_at)
               VALUES (?, ?, ?, ?)""",
            (_hash_token(token), user_id, now.isoformat(), (now + SESSION_LIFETIME).isoformat()),
        )
        return token


class RateLimiter:
    """Fixed-window limiter per key (client IP). Thread-safe; in-memory, resets on restart."""

    def __init__(self, max_attempts: int, window_seconds: float) -> None:
        self._max = max_attempts
        self._window = window_seconds
        self._hits: dict[str, tuple[float, int]] = {}
        self._lock = threading.Lock()

    def allow(self, key: str) -> bool:
        now = time.monotonic()
        with self._lock:
            started, count = self._hits.get(key, (now, 0))
            if now - started >= self._window:
                started, count = now, 0
            self._hits[key] = (started, count + 1)
            return count < self._max
