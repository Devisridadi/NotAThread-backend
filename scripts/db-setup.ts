// Creates the two database roles and the development and test databases on a local PostgreSQL.
// Usage: npm run db:setup
// The superuser password is read from ../_postgres/superuser-password.txt (written by pg:install),
// or give a full address in DATABASE_SUPERUSER_URL.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { runScript } from './run-script';

const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));

function readEnvFile(name: string): Record<string, string> {
  const file = join(repo, name);
  if (!existsSync(file)) throw new Error(`${name} is missing. Create it with: npm run env:init`);
  return Object.fromEntries(
    readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .flatMap((line) => {
        const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
        return match ? [[match[1], match[2]] as [string, string]] : [];
      }),
  );
}

function target(value: string | undefined, name: string) {
  if (!value) throw new Error(`${name} is not set.`);
  const parsed = new URL(value);
  const part = {
    role: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database: parsed.pathname.slice(1),
    host: parsed.hostname,
    port: parsed.port || '5432',
  };
  for (const word of [part.role, part.database]) {
    if (!/^[a-z_][a-z0-9_]*$/.test(word)) throw new Error(`${name} must use simple lower-case names.`);
  }
  return part;
}

await runScript(async () => {
  const sets = ['.env', '.env.test'].map((name) => {
    const values = readEnvFile(name);
    return {
      app: target(values.DATABASE_URL, `DATABASE_URL in ${name}`),
      owner: target(values.DATABASE_MIGRATION_URL, `DATABASE_MIGRATION_URL in ${name}`),
    };
  });
  const first = sets[0]!;
  if (!['localhost', '127.0.0.1', '::1'].includes(first.owner.host)) {
    throw new Error('db:setup is only for a database on this computer.');
  }

  let superuserUrl = process.env.DATABASE_SUPERUSER_URL;
  if (!superuserUrl) {
    const passwordFile = resolve(process.env.NAT_POSTGRES_DIR ?? join(repo, '..', '_postgres'), 'superuser-password.txt');
    if (!existsSync(passwordFile)) {
      throw new Error('Superuser password not found. Run npm run pg:install, or set DATABASE_SUPERUSER_URL.');
    }
    const password = encodeURIComponent(readFileSync(passwordFile, 'utf8').trim());
    superuserUrl = `postgres://postgres:${password}@${first.owner.host}:${first.owner.port}/postgres`;
  }

  const client = new pg.Client({ connectionString: superuserUrl });
  await client.connect();
  try {
    for (const { app, owner } of sets) {
      for (const { role, password } of [owner, app]) {
        const found = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
        const verb = found.rowCount ? 'ALTER' : 'CREATE';
        await client.query(
          `${verb} ROLE ${role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD ${client.escapeLiteral(password)}`,
        );
      }
      const database = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [owner.database]);
      if (!database.rowCount) {
        await client.query(`CREATE DATABASE ${owner.database} OWNER ${owner.role} TEMPLATE template0 ENCODING 'UTF8'`);
        console.log(`Created database ${owner.database}.`);
      }
      await client.query(`REVOKE ALL ON DATABASE ${owner.database} FROM PUBLIC`);
      await client.query(`GRANT CONNECT ON DATABASE ${owner.database} TO ${app.role}`);
    }
    console.log('Roles and databases are ready. Next: npm run db:migrate');
  } finally {
    await client.end();
  }
});
