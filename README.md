# MountDone

Plan your days around the goals that matter. Goals → tasks → tracked time, with a Today list, a weekly
planner, a focus timer, and a weekly review. Installable as a PWA on macOS, Windows, Linux, iOS and Android.
A self-hosted server app: sign in from any device; each user has their own goals and tasks. A local
cache keeps the app usable during short offline periods.

## Features

- **Goals** with milestones, target date, colour, status; progress and hours per goal.
- **Today**: tasks planned for today plus overdue, quick add, time tracked per goal.
- **Week planner**: drag tasks between days and an unscheduled backlog; reorder by dropping on a task.
- **Focus mode**: one task, start/pause timer, complete and move to the next task.
- **Weekly review**: hours per goal, completed tasks, stalled goals, reflection, focus goals for next week.
- **Keyboard**: `N` new task, `F` focus, `⌘/Ctrl+K` command menu, `Space` start/pause and
  `⌘/Ctrl+Enter` complete in focus mode, `?` help.
- **Settings**: light/dark/system theme, week start, sync account, agent tokens, JSON export/import.
- **Claude integration (MCP)**: Claude Code / Claude Desktop can read and fill goals and tasks.

## Architecture

```text
apps/web (PWA, React)                         apps/server (Fastify)
  ui/      pages, components                    routes/  auth, sync (HTTP)
   ↓                                             ↓
  app/     commands, queries, sync engine       domain/  AuthService, SyncService
   ↓                                             ↓
  infra/   Dexie (IndexedDB), HTTP client  ⇄    infra/   node:sqlite, scrypt
                 \                              /
                  packages/shared: zod schemas, date math, stats, LWW rule
```

The server is the source of truth; the app requires sign-in. The browser keeps a cache of the
signed-in user's data in IndexedDB and queues every local write in an outbox. The sync engine pushes the
outbox and pulls changes since its last cursor (`POST /api/sync`): on start, when the device comes back
online, about 1 s after a local change, and on demand.

Sessions: signing out (or signing in as another user) wipes the local cache, so a shared browser never
shows or uploads another user's data. If a session expires, the login page appears and unsynced changes
are kept for the same user.

**Conflict rule:** last write wins per record, by `updatedAt` (device clock). If the same task is edited on
two offline devices, the later edit replaces the whole record. Deletions are tombstones so they sync.

## Requirements

Node.js ≥ 24 (uses built-in `node:sqlite` and native TypeScript type stripping; developed on Node 26).

## Development

```sh
npm install
npm run dev:server     # API server on http://localhost:8787 (terminal 1)
npm run dev            # web app on http://localhost:5173, proxies /api to :8787 (terminal 2)
```

| Command             | Purpose                                                                                      |
| ------------------- | -------------------------------------------------------------------------------------------- |
| `npm test`          | Unit and integration tests (Vitest)                                                          |
| `npm run test:e2e`  | Playwright end-to-end tests; run `npm run build` and `npx playwright install chromium` first |
| `npm run lint`      | ESLint + Prettier check                                                                      |
| `npm run typecheck` | `tsc` for all packages                                                                       |
| `npm run build`     | Production build of the PWA into `apps/web/dist`                                             |
| `npm start`         | Server serving the built PWA and the API                                                     |

## Self-hosting the server

The server serves both the API and the PWA, so one URL is enough.

```sh
docker compose up -d --build     # http://<host>:8787
```

Or without Docker: `npm ci && npm run build && npm start`.

Then open the server URL and choose **Create an account**. Sign in with the same account on other
devices. Each user sees only their own data. Once all accounts exist, set `ALLOW_REGISTRATION=false`;
the login page then hides sign-up.

| Variable             | Default          | Meaning                                                                           |
| -------------------- | ---------------- | --------------------------------------------------------------------------------- |
| `HOST`               | `0.0.0.0`        | Listen address                                                                    |
| `PORT`               | `8787`           | Listen port                                                                       |
| `DATABASE_PATH`      | `./mountdone.db` | SQLite file (Docker: `/data/mountdone.db` on a volume)                            |
| `ALLOW_REGISTRATION` | `true`           | Allow creating new accounts                                                       |
| `CORS_ORIGINS`       | empty            | Comma-separated origins allowed cross-origin; only if the PWA is hosted elsewhere |
| `STATIC_DIR`         | empty            | Built PWA directory to serve                                                      |

See `.env.example`.

**Security:** put the server behind a reverse proxy with HTTPS (Caddy, nginx, Traefik). Passwords are
hashed with scrypt; session tokens are random 256-bit values stored as SHA-256 hashes and expire after
90 days. Login and registration are rate-limited to 10 requests per minute per IP. PWAs require HTTPS for
installation and offline caching except on `localhost`.

**Backup:** copy the SQLite file (stop the server or use `sqlite3 mountdone.db ".backup out.db"`), or use
**Settings → Export JSON** in the app (per user).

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
   that host. The first deploy writes `TRUST_PROXY=true` for this setup.

Deploy (and redeploy after changes):

```sh
scripts/deploy-synology.sh diskstation   # alias from ~/.ssh/config
```

Override defaults with `NAS_DIR=/volume2/docker/mountdone` or `MOUNTDONE_PORT=8788`.
After creating your account(s), set `ALLOW_REGISTRATION=false` in the NAS `.env` and redeploy.

## Claude (MCP)

`apps/mcp` is a local MCP server (stdio) that Claude starts. It reads and writes through your sync
server, so the app picks up Claude's changes on its next sync (and vice versa).

```text
Claude Code/Desktop ──stdio──> apps/mcp ──HTTPS /api/sync──> sync server <──sync── PWA
```

1. Sign in to the app.
2. **Settings → Account → Create agent token**. The token (`mdt_…`) is shown once.
3. Register the server with Claude Code (replace the path and values):

   ```sh
   claude mcp add mountdone --scope user \
     -e MOUNTDONE_URL=https://mountdone.example.com \
     -e MOUNTDONE_TOKEN=mdt_... \
     -- node /path/to/MountDone/apps/mcp/src/main.ts
   ```

   Claude Desktop: add to `claude_desktop_config.json`:

   ```json
   {
     "mcpServers": {
       "mountdone": {
         "command": "node",
         "args": ["/path/to/MountDone/apps/mcp/src/main.ts"],
         "env": { "MOUNTDONE_URL": "https://mountdone.example.com", "MOUNTDONE_TOKEN": "mdt_..." }
       }
     }
   }
   ```

   Requires `npm install` in the repository and Node.js ≥ 24 on the machine running Claude.

| Variable               | Required | Meaning                        |
| ---------------------- | -------- | ------------------------------ |
| `MOUNTDONE_URL`        | yes      | MountDone server URL           |
| `MOUNTDONE_TOKEN`      | yes      | Agent token from Settings      |
| `MOUNTDONE_WEEK_START` | no       | `monday` (default) or `sunday` |

**Tools:** `get_overview`, `list_goals`, `list_tasks`, `get_week` (read); `create_goal`,
`update_goal`, `add_milestone`, `update_milestone`, `create_tasks`, `update_task`, `complete_task`,
`delete_task`, `save_weekly_review` (write). Deletions are tombstones that sync to all devices.
Agent tokens can sync but cannot create or revoke tokens; revoke them in Settings.

Example prompts: "What's on my plate today?", "Break the goal _Launch portal_ into tasks and plan
them over next week", "Write my weekly review from what I completed".

## Installing the app

Open the app URL in Chrome/Edge (desktop or Android) and choose _Install_, or in Safari (iOS/macOS) choose
_Share → Add to Home Screen / Add to Dock_.

## License

[MIT](LICENSE)
