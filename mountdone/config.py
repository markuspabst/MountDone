"""Server configuration from environment variables."""

from __future__ import annotations

import os
from collections.abc import Mapping
from dataclasses import dataclass

DEFAULT_PORT = 8787


@dataclass(frozen=True)
class Config:
    host: str
    port: int
    database_path: str
    allow_registration: bool
    # Trust X-Forwarded-For/-Proto (client IP, https). Enable only behind a reverse proxy.
    trust_proxy: bool


def _bool(env: Mapping[str, str], name: str, *, default: bool) -> bool:
    value = env.get(name, "")
    if value == "":
        return default
    if value in ("true", "false"):
        return value == "true"
    raise ValueError(f'{name} must be "true" or "false", got "{value}"')


def _port(value: str) -> int:
    if value == "":
        return DEFAULT_PORT
    if not value.isdigit() or not 0 < int(value) < 65536:
        raise ValueError(f'PORT must be between 1 and 65535, got "{value}"')
    return int(value)


def load_config(env: Mapping[str, str] = os.environ) -> Config:
    return Config(
        host=env.get("HOST") or "0.0.0.0",
        port=_port(env.get("PORT", "")),
        database_path=env.get("DATABASE_PATH") or "./mountdone.db",
        allow_registration=_bool(env, "ALLOW_REGISTRATION", default=True),
        trust_proxy=_bool(env, "TRUST_PROXY", default=False),
    )
