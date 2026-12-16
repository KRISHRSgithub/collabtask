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
