// Creates .env and .env.test with new random secrets and database passwords. Existing files are never
// changed. Usage: npm run env:init
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const port = process.env.NAT_POSTGRES_PORT ?? '5432';
const random = (bytes) => randomBytes(bytes).toString('hex');

/** The value already used for a role, so both files agree. */
function passwordFrom(file, name) {
  if (!existsSync(file)) return null;
  const line = readFileSync(file, 'utf8').split(/\r?\n/).find((item) => item.startsWith(`${name}=`));
  try {
    return line ? new URL(line.slice(name.length + 1)).password || null : null;
  } catch {
    return null;
  }
}

const files = [join(repo, '.env'), join(repo, '.env.test')];
const found = (name) => files.map((file) => passwordFrom(file, name)).find(Boolean);
const ownerPassword = found('DATABASE_MIGRATION_URL') ?? random(18);
const appPassword = found('DATABASE_URL') ?? random(18);

const url = (role, password, database) => `postgres://${role}:${password}@localhost:${port}/${database}`;

function fill(template, values) {
  return template
    .split(/\r?\n/)
    .map((line) => {
      const name = line.match(/^([A-Z0-9_]+)=/)?.[1];
      return name && name in values ? `${name}=${values[name]}` : line;
    })
    .join('\n');
}

const template = readFileSync(join(repo, '.env.example'), 'utf8');
const targets = [
  { file: files[0], database: 'nat_dev', values: {} },
  {
    file: files[1],
    database: 'nat_test',
    values: { NODE_ENV: 'test', LOG_LEVEL: 'silent' },
  },
];

for (const { file, database, values } of targets) {
  if (existsSync(file)) {
    console.log(`Kept ${file}`);
    continue;
  }
  writeFileSync(
    file,
    fill(template, {
      DATABASE_URL: url('nat_app', appPassword, database),
      DATABASE_MIGRATION_URL: url('nat_owner', ownerPassword, database),
      SESSION_SECRET: random(32),
      CSRF_SECRET: random(32),
      ...values,
    }),
    'utf8',
  );
  console.log(`Created ${file}`);
}
