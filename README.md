# CollabTask
Multi-tenant issue tracker: React, TypeScript, Tailwind, React Query, Express, Prisma, PostgreSQL, Redis.

## Run
    cp .env.example .env   # change the secrets
    docker compose up --build
Open http://localhost:8080 (use `localhost`, which the browser treats as secure).

## Not done yet
- HTTPS and deployment to Render/EC2
- Sprint and member screens (the API exists)
- Prisma migrations (uses `db push`)
- Load test for the board query (measure with EXPLAIN ANALYZE)
- Live updates are 5s polling, not WebSockets

# CollabTask

A multi-tenant project and issue tracker. Teams create workspaces, invite members with roles, and move issues across a board. Each workspace's data is isolated from every other workspace.

**Stack:** React, TypeScript, Tailwind CSS, React Query · Node.js, Express, Zod · PostgreSQL, Prisma · Redis · Docker, Nginx, GitHub Actions

## What it does

- **Workspaces:** every user can create workspaces and belongs to several. Each workspace is its own tenant.
- **Roles:** `ADMIN`, `MEMBER` and `VIEWER`. Admins manage members and sprints, members create and move issues, viewers can only read.
- **Issue board:** issues sit in To do, In progress and Done columns. Changing a status updates the screen instantly and is undone with an error message if the server rejects it.
- **Sprints:** admins can create sprints and assign issues to them (API only for now).
- **Audit log:** member changes, issue creation and status changes are recorded with who did what and when.
- **Near-live updates:** the board refreshes every 5 seconds, so teammates' changes appear without a reload.

## Key design decisions

### Authentication
- Short-lived access tokens (15 minutes) are sent in the `Authorization` header.
- Refresh tokens (7 days) live in an `httpOnly`, `SameSite=Strict` cookie, so JavaScript cannot read them.
- **Rotation:** every refresh token works exactly once. Redis `GETDEL` makes the check atomic. If a used token is presented again, the whole session is revoked, because reuse suggests the token was stolen.
- **Logout and revocation:** a revoked session id goes on a Redis blacklist, which the auth middleware checks on every request.

### Tenant isolation and RBAC
- Every workspace route passes through a middleware that looks up the caller's membership for that workspace and compares their role with the minimum the route needs.
- A user who is not a member gets `404`, not `403`, so workspace ids can't be probed.
- Every database query on issues, sprints and logs is filtered by `workspaceId`.

### Idempotent issue creation
- `POST /issues` requires an `Idempotency-Key` header (a UUID created by the client).
- The key is stored on the issue with a unique constraint on `(workspaceId, creatorId, idempotencyKey)`. If a request is retried after a network failure, the second attempt returns the original issue instead of creating a duplicate.
- Reusing a key with a different title returns `409`.
- Using a database constraint, rather than a check-then-insert, keeps this safe when two retries arrive at the same moment.

### Concurrent edits
- Issues carry a `version` number. `PATCH` must send the version it last saw, and the update only applies if it still matches. Otherwise the API returns `409` and the UI rolls the card back.

### Optimistic UI
- Moving a card updates the React Query cache immediately (`onMutate`), restores the previous card if the request fails (`onError`), and re-syncs with the server afterwards (`onSettled`).

### Database
- Normalized tables: `User`, `Workspace`, `Member`, `Sprint`, `Issue`, `AuditLog`.
- Composite index on `Issue(workspaceId, status, updatedAt)` for filtered board queries.
- Issue changes and their audit log entries are written in one transaction.
- - Measured with `EXPLAIN ANALYZE` on 200,000 issues in one workspace (local Docker): the board query (filter by workspace and status, newest first, limit 200) runs as an index scan in about 0.2–0.3 ms of database execution time, with no separate sort step.

### Rate limiting and validation
- Redis counters limit requests per IP: 10 per minute on login and register, 300 per minute on the rest of the API.
- Every request body, query string and header is validated with Zod. Invalid input returns `400` with the first error message.

## API

All routes are under `/api`. Everything except `/auth/*` needs a bearer token.

| Method | Path | Minimum role | Purpose |
|---|---|---|---|
| POST | `/auth/register` | none | Create an account |
| POST | `/auth/login` | none | Sign in |
| POST | `/auth/refresh` | cookie | Rotate tokens |
| POST | `/auth/logout` | cookie | End the session |
| GET | `/workspaces` | any user | List your workspaces |
| POST | `/workspaces` | any user | Create a workspace (you become admin) |
| POST | `/workspaces/:wid/members` | ADMIN | Add a member by email with a role |
| GET | `/workspaces/:wid/sprints` | VIEWER | List sprints |
| POST | `/workspaces/:wid/sprints` | ADMIN | Create a sprint |
| GET | `/workspaces/:wid/issues` | VIEWER | List issues (filter by `status`, `sprintId`) |
| POST | `/workspaces/:wid/issues` | MEMBER | Create an issue (needs `Idempotency-Key`) |
| PATCH | `/workspaces/:wid/issues/:id` | MEMBER | Change status (needs `version`) |

## Run locally

You need Docker Desktop.

```
cp .env.example .env     # on Windows: copy .env.example .env
```

Open `.env` and replace the placeholder values with long random strings. Then:

```
docker compose up --build
```

Open http://localhost:8080.

## Tests and linting

The integration test checks that outsiders can't read a workspace, that a retried creation returns the same issue, and that a refresh token can't be used twice. It needs Postgres and Redis, so it runs in GitHub Actions on every pull request along with linting and a frontend build. To run it yourself:

```
cd server
npm install
npm run lint
npm test
```

## Project structure

```
collabtask/
├── docker-compose.yml
├── .github/workflows/ci.yml   # lint, API tests and frontend build on pull requests
├── server/
│   ├── prisma/schema.prisma   # data model and indexes
│   ├── src/app.ts             # auth, RBAC, routes, validation
│   └── test/api.test.ts       # integration test
└── web/
    ├── nginx.conf             # serves the site and proxies /api
    └── src/                   # React app (App.tsx, api.ts)
```

## Limitations and next steps

- Sprint and member management screens are not built yet; the API supports them.
- Updates use polling, not WebSockets.
- The database schema is applied with `prisma db push`, not versioned migrations.
- HTTPS and cloud deployment are not configured in this repository yet.
