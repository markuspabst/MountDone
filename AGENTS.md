# AGENTS.md

General rules: see `~/AGENTS.md`. This file holds project configuration only.

## Project Config

Language/Runtime: TypeScript; Node.js ≥ 24 (server runs `.ts` natively via type stripping); browser PWA
Build: `npm run build` (web only; server and shared run from source)
Test: `npm test` (Vitest); `npm run test:e2e` (Playwright, needs `npm run build`)
Lint: `npm run lint` (ESLint + Prettier)
Typecheck: `npm run typecheck`
Run: `npm run dev:server` + `npm run dev` (two terminals; web requires the API), `npm start` (server + built PWA)
Entry points: `apps/web/src/main.tsx`, `apps/server/src/main.ts`, `apps/mcp/src/main.ts` (MCP stdio)
Key dirs: `packages/shared` (schemas, domain logic), `apps/web/src/{ui,app,infra}`, `apps/server/src/{routes,domain,infra}`, `apps/mcp/src` (MCP tools over the sync API)
Important files: `packages/shared/src/schemas.ts`, `packages/shared/src/sync.ts`, `apps/web/src/infra/store.ts`, `apps/web/src/app/syncEngine.ts`, `apps/server/src/infra/database.ts` (migrations)
Required env vars: none for local use; server vars in `.env.example`
Glossary (`term`: meaning):

- `outbox`: local queue of records changed on this device and not yet acknowledged by the server
- `rev` / `cursor`: server-wide revision counter; client pulls changes with `rev > cursor`
- `tombstone`: record with `deletedAt` set instead of being deleted, so deletions sync
- `agent token`: long-lived `mdt_` API token for the MCP server; can sync, cannot manage tokens
- `DateKey`: `YYYY-MM-DD` calendar day in the user's local zone

## Project constraints

- Shared, server and MCP code must stay erasable TypeScript (no `enum`, no parameter properties; use `as const`
  objects) and import with explicit `.ts` extensions, because Node runs it without a build step.
- UI never imports from `infra/`; it goes through `app/`.
- Server is the source of truth; the browser cache belongs to the signed-in user and must be wiped on
  sign-out or user switch (`SyncEngine`).
