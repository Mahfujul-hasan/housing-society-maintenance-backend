# Housing Society Maintenance – Mock API

This is a mock REST API for the Housing Society Maintenance & Operations frontend. It uses json-server 0.17 as a library (lowdb storage, CORS, static files) underneath a custom Express layer that implements the real contract: auth, RBAC, workflows, validation and envelopes.

Because the frontend talks only to the contract in [API_CONTRACT.md](API_CONTRACT.md), replacing this server with the real backend later needs a single change: `VITE_API_URL`.

## Quick start

```bash
pnpm install
pnpm seed      # writes db.json with ~60 days of realistic demo data
pnpm dev       # http://localhost:4000/api/v1 (restarts when src/ changes)
pnpm smoke     # end-to-end check on a throwaway copy (port 4100)
```

- If `db.json` is missing, `pnpm start` and `pnpm dev` seed it automatically.
- `pnpm reset` reseeds and then starts the server.
- The seed is deterministic: the same ids and story every run. Timestamps are relative to "now", so dashboards always look current.

Configuration is optional. Copy `.env.example` to `.env`. The useful settings are:

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `4000` | Port the server listens on |
| `MOCK_DELAY_MS` | `0` | Adds artificial latency so you can check loading states |
| `JOBS_INTERVAL_MS` | `60000` | How often background jobs run. `0` turns them off. |
| `EXPOSE_RAW_DB` | `true` | Serves the raw json-server router, unauthenticated, at `/__db` for debugging |

## Demo logins

Every account uses the password `password123`.

| Email | Role | What the account has |
| --- | --- | --- |
| admin@society.test | Society Admin | Full access, review queue, reports and audit |
| supervisor@society.test | Supervisor (Blocks A–B) | Verification queue, roster, leave recommendations |
| supervisor2@society.test | Supervisor (Blocks C–D) | |
| supervisor3@society.test | Supervisor (Blocks E–F) | |
| staff@society.test | Maintenance Staff (electrician) | Open tasks due today and tomorrow, one paused job, a pending leave request |
| security@society.test | Security | Incidents, patrol rounds, gate complaint |
| committee@society.test | Management Committee | Read-only dashboards and reports |
| tenant@society.test | Tenant of A-1B (Bangla UI) | One complaint in every status, including need-information and resolved-awaiting-close |
| owner@society.test | Owner of A-2A and A-1B (forest-sage theme) | Can see tenant complaints that the tenant shared with the owner |

Phone numbers work as login identifiers too (`017…`, visible in `db.json`).

## How the server is organised

```
server.js              boot: json-server router + /api/v1 + jobs
src/config.js          env → config
src/app.js             route table, auth, error handling
src/core/              db helpers, http envelopes, validation, query engine, generic CRUD, audit, notify, idempotency
src/auth/              permissions catalogue, role defaults, tokens, auth context, middleware
src/domain/            business rules: complaint machine, work orders, SLA, roster engine, maintenance, jobs
src/modules/           one router per resource (thin: validate → domain → present)
seed/                  deterministic demo data built with the same domain rules
scripts/smoke-test.js  end-to-end test
```

## Swapping in the real backend

1. Implement the endpoints in [API_CONTRACT.md](API_CONTRACT.md). The NestJS backend can use `src/domain/*` as its reference for the business rules.
2. In the frontend, set `VITE_API_URL=https://api.example.com/api/v1`.
3. Remove anything that is mock-only: `/__db` and the forgot-password token that the mock prints to the console.

## Limits of the mock

- Tokens are JWT-shaped but unsigned. Passwords are stored in plain text. This is for local development only.
- There is no real email, SMS or push. Notifications are in-app records only.
- All data lives in one JSON file, which is rewritten on every change. This is fine for demo-scale data.
