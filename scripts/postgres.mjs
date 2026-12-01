// A local PostgreSQL 17 for development on Windows that needs no administrator rights: the official
// portable build, kept beside the repositories in ../_postgres (not part of any repository).
// Usage: node scripts/postgres.mjs install | start | stop | status
//   NAT_POSTGRES_DIR    another folder for the program and the data
//   NAT_POSTGRES_PORT   another port (default 5432); DATABASE_URL in .env must match
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const VERSION = '17.11-1';
const URL = `https://get.enterprisedb.com/postgresql/postgresql-${VERSION}-windows-x64-binaries.zip`;

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const root = resolve(process.env.NAT_POSTGRES_DIR ?? join(repo, '..', '_postgres'));
const port = process.env.NAT_POSTGRES_PORT ?? '5432';
const dist = join(root, 'dist');
const data = join(root, 'data');
const passwordFile = join(root, 'superuser-password.txt');
const logFile = join(root, 'postgres.log');
const bin = (name) => join(dist, 'pgsql', 'bin', `${name}.exe`);

function fail(message) {
  console.error(message);
  process.exit(1);
}

async function download(target) {
  console.log(`Downloading PostgreSQL ${VERSION} (about 340 MB)...`);
  const response = await fetch(URL);
  if (!response.ok || !response.body) fail(`Download failed with status ${response.status}.`);
  await pipeline(Readable.fromWeb(response.body), createWriteStream(`${target}.part`));
  renameSync(`${target}.part`, target);
}

async function install() {
  if (process.platform !== 'win32') fail('This script is for Windows. Use your own PostgreSQL 17 instead.');
  mkdirSync(join(root, 'downloads'), { recursive: true });
  if (!existsSync(bin('pg_ctl'))) {
    const zip = join(root, 'downloads', `postgresql-${VERSION}.zip`);
    if (!existsSync(zip)) await download(zip);
    console.log('Unpacking...');
    rmSync(dist, { recursive: true, force: true });
    mkdirSync(dist, { recursive: true });
    // The tar that ships with Windows reads zip files. pgAdmin and the symbols are not needed.
    execFileSync(
      join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'),
      ['-xf', zip, '-C', dist, '--exclude=pgsql/pgAdmin 4', '--exclude=pgsql/symbols', '--exclude=pgsql/doc'],
      { stdio: 'inherit' },
    );
  }
  if (!existsSync(join(data, 'PG_VERSION'))) {
    console.log('Creating the database cluster...');
    if (!existsSync(passwordFile)) writeFileSync(passwordFile, randomBytes(24).toString('hex'), 'utf8');
    execFileSync(
      bin('initdb'),
      ['-D', data, '-U', 'postgres', '--auth=scram-sha-256', `--pwfile=${passwordFile}`, '--encoding=UTF8', '--locale=C'],
      { stdio: 'inherit' },
    );
    // Only this computer may connect.
    const settings = join(data, 'postgresql.conf');
    writeFileSync(settings, `${readFileSync(settings, 'utf8')}\nlisten_addresses = 'localhost'\nport = ${port}\ntimezone = 'UTC'\n`);
  }
  console.log(`PostgreSQL is installed in ${root}. Start it with: npm run pg:start`);
}

const running = () => existsSync(join(data, 'PG_VERSION')) && spawnSync(bin('pg_ctl'), ['-D', data, 'status']).status === 0;

function start() {
  if (!existsSync(join(data, 'PG_VERSION'))) fail('PostgreSQL is not installed yet. Run: npm run pg:install');
  if (running()) return console.log('PostgreSQL is already running.');
  // The server keeps these handles, so they must not be the terminal's own or the command never returns.
  const result = spawnSync(bin('pg_ctl'), ['-D', data, '-l', logFile, '-w', '-o', `-p ${port}`, 'start'], { stdio: 'ignore' });
  if (result.status !== 0) {
    const tail = existsSync(logFile) && statSync(logFile).size ? readFileSync(logFile, 'utf8').split('\n').slice(-15).join('\n') : '';
    fail(`PostgreSQL did not start.\n${tail}`);
  }
  console.log(`PostgreSQL is running on localhost:${port}.`);
}

function stop() {
  if (!running()) return console.log('PostgreSQL is not running.');
  execFileSync(bin('pg_ctl'), ['-D', data, '-m', 'fast', '-w', 'stop'], { stdio: 'inherit' });
}

const commands = {
  install,
  start,
  stop,
  status: () => console.log(running() ? `Running on localhost:${port}.` : 'Not running.'),
};
const command = commands[process.argv[2]];
if (!command) fail('Usage: node scripts/postgres.mjs install | start | stop | status');
await command();
