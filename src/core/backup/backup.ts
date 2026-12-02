/**
 * Database backups (blueprint 2.8 `db.backup`): `pg_dump` into the private file store, 30 daily and 12
 * monthly copies kept. Restoring goes into an empty database only; see docs/backups.md.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { Storage } from '../storage/storage';

const run = promisify(execFile);

export const BACKUP_PREFIX = 'backups/';
const DAILY = 'backups/daily/';
const MONTHLY = 'backups/monthly/';
export const KEEP_DAILY = 30;
export const KEEP_MONTHLY = 12;
const TIMEOUT_MS = 30 * 60 * 1000;

/** The portable PostgreSQL that `npm run pg:install` puts beside the repositories (Windows). */
const PORTABLE = fileURLToPath(new URL('../../../../_postgres/dist/pgsql/bin', import.meta.url));

export function pgTool(name: 'pg_dump' | 'pg_restore', binDir?: string): string {
  const file = process.platform === 'win32' ? `${name}.exe` : name;
  if (binDir) return join(binDir, file);
  const portable = join(PORTABLE, file);
  // Without either, the tool is looked for on the PATH.
  return existsSync(portable) ? portable : file;
}

/** The connection as separate arguments, so the password never appears in a process list. */
function connection(url: string): { args: string[]; env: NodeJS.ProcessEnv } {
  const parsed = new URL(url);
  const sslMode = parsed.searchParams.get('sslmode');
  return {
    args: [
      '--host', parsed.hostname,
      '--port', parsed.port || '5432',
      '--username', decodeURIComponent(parsed.username),
      '--dbname', decodeURIComponent(parsed.pathname.slice(1)),
      '--no-password',
    ],
    env: { ...process.env, PGPASSWORD: decodeURIComponent(parsed.password), ...(sslMode ? { PGSSLMODE: sslMode } : {}) },
  };
}

async function tool(name: 'pg_dump' | 'pg_restore', args: string[], env: NodeJS.ProcessEnv, binDir?: string): Promise<void> {
  try {
    await run(pgTool(name, binDir), args, { env, timeout: TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 });
  } catch (error) {
    const { code, stderr } = error as { code?: string | number; stderr?: string };
    if (code === 'ENOENT') throw new Error(`${name} was not found. Install the PostgreSQL 17 client tools or set PG_BIN_DIR.`);
    throw new Error(`${name} failed: ${(stderr ?? '').trim().split('\n').slice(-5).join(' | ') || String(code)}`);
  }
}

/** Writes the whole database to one compressed file, then reads its list back to be sure it is whole. */
export async function dumpDatabase(databaseUrl: string, file: string, binDir?: string): Promise<void> {
  const { args, env } = connection(databaseUrl);
  await tool('pg_dump', [...args, '--format=custom', '--file', file], env, binDir);
  await tool('pg_restore', ['--list', file], env, binDir);
}

/**
 * Loads a dump into an empty database, all or nothing. Owners and rights are left out: run the
 * migrations afterwards to give the app role its rights again.
 */
export async function restoreDatabase(ownerUrl: string, file: string, binDir?: string): Promise<void> {
  const { args, env } = connection(ownerUrl);
  await tool('pg_restore', [...args, '--no-owner', '--no-privileges', '--single-transaction', file], env, binDir);
}

export interface BackupInput {
  databaseUrl: string;
  storage: Storage;
  binDir?: string;
  now?: Date;
}

export interface BackupResult {
  key: string;
  bytes: number;
  removed: number;
}

/** `2026-12-03t21-30-05` (UTC): sorts by age and is a safe file key. */
const stamp = (when: Date) => when.toISOString().slice(0, 19).replaceAll(':', '-').toLowerCase();

export async function backupToStorage({ databaseUrl, storage, binDir, now = new Date() }: BackupInput): Promise<BackupResult> {
  const folder = await mkdtemp(join(tmpdir(), 'nat-backup-'));
  try {
    const file = join(folder, 'database.dump');
    await dumpDatabase(databaseUrl, file, binDir);
    const body = await readFile(file);
    const key = `${DAILY}nat-${stamp(now)}.dump`;
    await storage.write('private', key, body, 'application/octet-stream');
    // The first backup of each month is also kept for a year.
    const monthly = `${MONTHLY}nat-${stamp(now).slice(0, 7)}.dump`;
    if (!(await storage.list('private', MONTHLY)).includes(monthly)) {
      await storage.write('private', monthly, body, 'application/octet-stream');
    }
    return { key, bytes: body.length, removed: await prune(storage) };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** Removes the copies beyond the newest 30 daily and 12 monthly. */
export async function prune(storage: Storage): Promise<number> {
  let removed = 0;
  for (const [prefix, keep] of [[DAILY, KEEP_DAILY], [MONTHLY, KEEP_MONTHLY]] as const) {
    const keys = (await storage.list('private', prefix)).sort();
    for (const key of keys.slice(0, Math.max(0, keys.length - keep))) {
      await storage.remove('private', key);
      removed += 1;
    }
  }
  return removed;
}

export async function latestBackupKey(storage: Storage): Promise<string | null> {
  return (await storage.list('private', DAILY)).sort().at(-1) ?? null;
}

/** When a daily backup was made, from its name. */
export function backupTime(key: string): Date | null {
  const match = key.match(/nat-(\d{4}-\d{2}-\d{2})t(\d{2})-(\d{2})-(\d{2})\.dump$/);
  return match ? new Date(`${match[1]}T${match[2]}:${match[3]}:${match[4]}Z`) : null;
}

/** Copies one stored backup to a file on this computer. */
export async function fetchBackup(storage: Storage, key: string, file: string): Promise<void> {
  const body = await storage.read('private', key);
  if (!body) throw new Error(`There is no backup called ${key}.`);
  await writeFile(file, body);
}
