// Runs Vitest from the folder's real spelling. On Windows a terminal may use `c:\` where the disk says
// `C:\`, and Vitest then loads itself twice and finds no tests.
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = realpathSync.native(resolve(fileURLToPath(new URL('..', import.meta.url))));
const result = spawnSync(
  process.execPath,
  [join(root, 'node_modules', 'vitest', 'vitest.mjs'), 'run', ...process.argv.slice(2)],
  { cwd: root, stdio: 'inherit' },
);
process.exit(result.status ?? 1);
