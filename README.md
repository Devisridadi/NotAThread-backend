# backend

Express API and queue worker, on http://localhost:4000. Needs Node 22.14 or newer.

Built so far: the database (every table), the base (settings, security, logging, audit, queue, email),
customer accounts and admin sign-in. Other modules are empty.

## First setup (Windows, PowerShell)

```powershell
npm install
npm run pg:install      # portable PostgreSQL 17 in ..\_postgres; no administrator rights
npm run pg:start
npm run env:init        # .env and .env.test with random secrets (never overwrites)
npm run db:setup        # roles nat_owner and nat_app, databases nat_dev and nat_test
npm run db:migrate
npm run db:seed         # sample data, marked is_sample; remove with: npm run db:seed -- --remove
npm run admin:create    # the only way to make an admin
```

Already have PostgreSQL 17? Skip `pg:install` and `pg:start`, run `env:init`, set the port in `.env` and
`.env.test` if needed, and give `db:setup` a superuser address in `DATABASE_SUPERUSER_URL`.
Another port or folder for the portable one: `NAT_POSTGRES_PORT`, `NAT_POSTGRES_DIR`.

## Run

```powershell
npm run pg:start        # after starting the computer
npm run dev             # API
npm run dev:worker      # sends queued emails; run it in a second terminal
```

`/api/v1/health` says the process is up; `/api/v1/ready` also checks the database and queue.
Without SMTP settings, emails are written to `.local\emails` instead of being sent.

## Checks

```powershell
npm run typecheck
npm run lint:boundaries
npm test                # uses nat_test, which the tests empty
npm test -- --coverage
```

## Changing the database

Edit `src/core/db/schema/*.schema.ts`, run `npm run db:generate`, read the new SQL in `drizzle/`, then
`npm run db:migrate`. Migrations only go forward. Mark foreign keys that cross modules with `-- xmod`.

## Structure

```text
ARCHITECTURE.md     master copy of the rules and decisions
docs/               notes, such as the admin data-shape check
drizzle/            SQL migrations
scripts/            local PostgreSQL, migrate, seed, create admin
src/
  contracts/        master copy of shared types and input rules; run `npm run sync` in web and admin
  core/             shared infrastructure; core/db/schema holds the tables
  modules/          one folder per business module (identity and notifications so far)
  composition-root.ts, server.ts, worker.ts
test/               Vitest and Supertest
```

## Deploying (not done yet)

Run `db:migrate` with `DATABASE_MIGRATION_URL` set to the owner role, after creating the app role named
in `DATABASE_URL`. Then start two processes: `npm start` (API) and `npm run start:worker`. Required
settings are in ARCHITECTURE.md 0.10. The migration role needs permission to create the `citext` and
`pg_trgm` extensions.
