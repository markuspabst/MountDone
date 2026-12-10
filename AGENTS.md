# AGENTS.md

General rules: see `~/AGENTS.md`. This file holds project configuration only.

## Project Config

Language/Runtime: Python ≥ 3.13 (uv); FastAPI + Jinja2 + htmx; SQLite (stdlib `sqlite3`)
Build: none (Docker: `docker compose build`)
Test: `uv run pytest` (browser tests need `uv run playwright install chromium`; skip with `-m "not browser"`)
Lint: `uv run ruff check . && uv run ruff format --check .`
Typecheck: `uv run mypy`
Run: `uv run python -m mountdone`
Entry points: `mountdone/__main__.py`, `mountdone/app.py` (`create_app`)
Key dirs: `mountdone/` (domain, planner, reports, repository, auth, mcp_server), `mountdone/web/` (pages, actions, templates, static), `tests/`
Important files: `mountdone/db.py` (migrations), `mountdone/planner.py` (use cases shared by web and MCP), `mountdone/repository.py` (user-scoped SQL)
Required env vars: none for local use; server vars in `.env.example`
Glossary (`term`: meaning):

- `agent token`: per-user `mdt_` bearer token for the MCP endpoint; cannot manage tokens or passwords
- `backlog`: open tasks without a scheduled day
- `stalled goal`: active goal with no tracked time and no completed task in the week

## Project constraints

- Layering: `web/` and `mcp_server.py` → `planner.py`/`reports.py` → `domain.py` → `repository.py`/`auth.py`.
  Web and MCP must not run SQL directly.
- Every repository query is scoped by `user_id`; ids from requests are never trusted without that scope.
- Form actions are POST + redirect; links in templates use `safe_next()` for any user-supplied target.
- Vendored JS lives in `mountdone/web/static/vendor/` with the version in the file name; do not edit it.
