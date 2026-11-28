# backend

Express API. Runs on http://localhost:4000. Only the health check exists so far.

```powershell
npm install
npm run dev
npm run typecheck
```

## Structure

```text
ARCHITECTURE.md     master copy of the rules and decisions
drizzle/            SQL migrations
src/
  contracts/        master copy of shared types; run `npm run sync` in web and admin after changes
  core/             shared infrastructure
  modules/          one folder per business module
  composition-root.ts, server.ts, worker.ts
```
