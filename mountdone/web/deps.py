"""Request-scoped dependencies: database connection, current user, planner."""

from __future__ import annotations

import sqlite3
from collections.abc import Iterator
from typing import Annotated

from fastapi import Depends, HTTPException, Request, status

from mountdone import db
from mountdone.auth import AuthService
from mountdone.config import Config
from mountdone.domain import User
from mountdone.planner import Planner
from mountdone.repository import Repository

SESSION_COOKIE = "md_session"


class LoginRequiredError(Exception):
    """Raised when a page needs a signed-in user; handled by redirecting to /login."""


def get_config(request: Request) -> Config:
    config: Config = request.app.state.config
    return config


def get_conn(config: Annotated[Config, Depends(get_config)]) -> Iterator[sqlite3.Connection]:
    conn = db.connect(config.database_path)
    try:
        yield conn
    finally:
        conn.close()


Conn = Annotated[sqlite3.Connection, Depends(get_conn)]


def get_user(request: Request, conn: Conn) -> User:
    token = request.cookies.get(SESSION_COOKIE)
    user = None if token is None else AuthService(conn).user_for_session(token)
    if user is None:
        raise LoginRequiredError
    return user


CurrentUser = Annotated[User, Depends(get_user)]


def get_planner(conn: Conn, user: CurrentUser) -> Planner:
    return Planner(Repository(conn, user.id), user)


CurrentPlanner = Annotated[Planner, Depends(get_planner)]


def client_ip(request: Request, config: Config) -> str:
    """Client address for rate limiting; X-Forwarded-For only when a trusted proxy is configured."""
    if config.trust_proxy:
        forwarded = request.headers.get("x-forwarded-for", "")
        if forwarded:
            return forwarded.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


def require_same_origin(request: Request, config: Config) -> None:
    """CSRF defense for state-changing browser requests in addition to SameSite cookies.

    Behind a trusted proxy the public host comes from X-Forwarded-Host when the proxy rewrites Host.
    """
    origin = request.headers.get("origin")
    if origin is None:
        return
    forwarded_host = request.headers.get("x-forwarded-host") if config.trust_proxy else None
    host = forwarded_host or request.headers.get("host", "")
    if origin.split("://", 1)[-1] != host:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Cross-origin request blocked")


def safe_next(next_url: str) -> str:
    """Restricts redirect/link targets to local paths (no open redirects, no javascript: URLs)."""
    if next_url.startswith("/") and not next_url.startswith("//") and "\\" not in next_url:
        return next_url
    return "/"
