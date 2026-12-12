# MountDone

Plan your days around the goals that matter. Goals → tasks → tracked time, with a Today list, a weekly
planner, a focus timer and a weekly review. A self-hosted web app with accounts; Claude can read and
fill your plan over MCP.

## Features

- **Goals** with milestones, target date, colour, status; progress and hours per goal.
- **Today**: tasks planned for today plus overdue, quick add, time tracked per goal; a day view
  shows tasks with a start time as blocks (length = estimate). Drag a task onto a time to schedule it.
- **Week planner**: drag tasks between days and an unscheduled backlog; reorder within a day.
- **Focus mode**: one task, start/pause timer, complete and move on.
- **Weekly review**: hours per goal, completed tasks, stalled goals, reflection, focus goals for next week.
- **Keyboard**: `N` new task; `T`/`W`/`F`/`G`/`R`/`S` open Today, Week, Focus, Goals, Review,
  Settings; `⌘/Ctrl+K` command menu, `Space` start/pause and
  `⌘/Ctrl+Enter` complete in focus mode, `?` help.
- **Accounts**: several users, each with their own data; light/dark/system theme; week start.
- **Claude (MCP)**: built-in MCP endpoint at `/mcp`, authenticated with per-user agent tokens.
- **Backup**: JSON export/import per user.

## Architecture

One Python process, one SQLite file. The server renders HTML; [htmx](https://htmx.org) submits forms
and swaps pages without full reloads. No build step, no client-side state.

```text
Browser ──HTML/forms──┐                     ┌── web/        pages + form actions (FastAPI, Jinja2)
                      ├──> FastAPI app ─────┤
Claude ──MCP /mcp─────┘                     └── mcp_server  MCP tools (official `mcp` SDK)
                                                    │
                                    planner.py / reports.py   use cases, read models
                                                    │
                                    domain.py                 entities, date math, stats (pure)
                                                    │
                                    repository.py / auth.py   SQLite (stdlib sqlite3), scrypt
```

Every query is scoped to the signed-in user (or the user owning the agent token). Dates are stored as
UTC; "today" and week boundaries use the user's time zone, taken from the browser at sign-in.

## Requirements

Python ≥ 3.13 and [uv](https://docs.astral.sh/uv/).

## Development

```sh
uv sync
uv run python -m mountdone            # http://localhost:8787
```

| Command | Purpose |
|---|---|
| `uv run pytest` | All tests (unit, HTTP, MCP, browser) |
| `uv run playwright install chromium` | One-time, for the browser tests (`-m "not browser"` skips them) |
| `uv run ruff check . && uv run ruff format --check .` | Lint and format check |
| `uv run mypy` | Type check (strict) |

## Self-hosting

```sh
docker compose up -d --build     # http://<host>:8787
```

Or without Docker: `uv sync --no-dev && uv run python -m mountdone`.

Open the URL, choose **Create an account**, and sign in on other devices with the same account. Each
user sees only their own data. Once all accounts exist, set `ALLOW_REGISTRATION=false`.

| Variable | Default | Meaning |
|---|---|---|
| `HOST` | `0.0.0.0` | Listen address |
| `PORT` | `8787` | Listen port |
| `DATABASE_PATH` | `./mountdone.db` | SQLite file (Docker: `/data/mountdone.db` on a volume) |
| `ALLOW_REGISTRATION` | `true` | Allow creating new accounts |
| `TRUST_PROXY` | `false` | Trust `X-Forwarded-For/-Proto/-Host`; set `true` only behind a reverse proxy |
| `MOUNTDONE_PORT` | `8787` | Host port used by `docker compose` |

See `.env.example`.

**Security:** run behind HTTPS (reverse proxy). Passwords are hashed with scrypt; session and agent
tokens are random 256-bit values stored as SHA-256 hashes; sessions expire after 90 days and use
`HttpOnly`, `SameSite=Lax` cookies (`Secure` over HTTPS). State-changing requests with a foreign `Origin`
are rejected. Sign-in and sign-up are limited to 10 attempts per minute per client IP.

**Backup:** copy the SQLite file (`sqlite3 mountdone.db ".backup backup.db"` while running), or use
**Settings → Export JSON** per user.

## Deploy to Synology

`scripts/deploy-synology.sh <ssh-alias>` uploads the source over SSH, builds the image on the NAS and
starts it with `docker compose` (no Docker needed on your Mac). Data stays in the Docker volume
`mountdone_mountdone-data` across redeploys; settings live in `/volume1/docker/mountdone/.env` on the NAS
(created on first deploy, never overwritten).

One-time setup on the NAS (DSM 7.2+):

1. Install **Container Manager**; enable SSH (**Control Panel → Terminal & SNMP**); set up key login.
2. Let your user run Docker without sudo (unverified on every DSM version; the socket group may reset
   after Container Manager updates; the script tells you if it does):

   ```sh
   sudo synogroup --add docker $USER
   sudo chown root:docker /var/run/docker.sock
   ```

3. HTTPS via **Control Panel → Login Portal → Advanced → Reverse Proxy → Create**:
   source `HTTPS`, host `mountdone.<your-domain>`, port `443`; destination `HTTP`, `localhost`, `8787`.
   Add a certificate under **Control Panel → Security → Certificate** (Let's Encrypt) and assign it to
   that host. The first deploy writes `TRUST_PROXY=true` for this setup. If forms fail with
   "Cross-origin request blocked", add the custom headers `X-Forwarded-Host: $host` and
   `X-Forwarded-Proto: $scheme` in the reverse proxy rule (DSM's default headers are unverified).

Deploy (and redeploy after changes):

```sh
scripts/deploy-synology.sh diskstation   # alias from ~/.ssh/config
```

Override defaults with `NAS_DIR=/volume2/docker/mountdone` or `MOUNTDONE_PORT=8788`.

## Claude (MCP)

The server exposes MCP over streamable HTTP at `/mcp`. Each request needs an agent token, which
selects the user.

1. Sign in, open **Settings → Claude (MCP) → Create agent token**. The token (`mdt_…`) is shown once,
   together with the ready-made command.
2. Register it with Claude Code:

   ```sh
   claude mcp add --transport http mountdone https://mountdone.example.com/mcp \
     --header "Authorization: Bearer mdt_..."
   ```

   Other MCP clients: URL `https://<host>/mcp`, header `Authorization: Bearer mdt_...`.

**Tools:** `get_overview`, `list_goals`, `list_tasks`, `get_week` (read); `create_goal`, `update_goal`,
`add_milestone`, `update_milestone`, `create_tasks`, `update_task`, `complete_task`, `delete_task`,
`save_weekly_review` (write). Tokens cannot change passwords or manage tokens; revoke them in Settings.

Example prompts: "What's on my plate today?", "Break the goal *Launch portal* into tasks and plan them
over next week", "Write my weekly review from what I completed".

## License

[MIT](LICENSE)
