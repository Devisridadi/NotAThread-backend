// Makes an admin account, or sets a new password for one. This is the only way (D19).
//   npm run admin:create
//   npm run admin:create -- --name "Shop Owner" --email owner@example.com
//   npm run admin:create -- --email owner@example.com --reset-password
// The password is asked for without showing it. For scripts: --password-stdin reads it from input.
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { parseArgs } from 'node:util';
import { adminAccountSchema, ADMIN_PASSWORD_MIN_LENGTH } from '@nat/contracts/identity/schemas';
import { buildServices } from '../src/composition-root';
import { loadEnv } from '../src/core/config/env';
import { runScript } from './run-script';

let muted = false;
const output = new Writable({
  write(chunk, _encoding, done) {
    if (!muted) process.stdout.write(chunk);
    done();
  },
});

/**
 * One reader for all questions, so nothing typed or pasted early is lost. A hidden answer is not
 * shown while it is typed.
 */
function openPrompter() {
  const reader = createInterface({ input: process.stdin, output, terminal: true });
  const lines = reader[Symbol.asyncIterator]();
  return {
    async ask(question: string, hidden = false): Promise<string> {
      muted = false;
      reader.setPrompt(question);
      reader.prompt();
      muted = hidden;
      const line = await lines.next();
      muted = false;
      if (hidden) process.stdout.write('\n');
      if (line.done) throw new Error('Stopped. No account was changed.');
      return line.value;
    },
    close: () => reader.close(),
  };
}

async function readInput(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  // Windows tools may add a byte-order mark and a line end.
  return Buffer.concat(chunks).toString('utf8').replace(/^﻿/, '').replace(/\r?\n$/, '');
}

await runScript(async () => {
  const { values } = parseArgs({
    options: {
      name: { type: 'string' },
      email: { type: 'string' },
      'reset-password': { type: 'boolean', default: false },
      'password-stdin': { type: 'boolean', default: false },
    },
  });
  const reset = values['reset-password'];
  const piped = values['password-stdin'];
  if (!piped && !process.stdin.isTTY) {
    throw new Error('Run this in a terminal, or give the password with --password-stdin.');
  }
  if (piped && (!values.email || (!reset && !values.name))) {
    throw new Error('With --password-stdin, also give --email (and --name for a new account).');
  }

  let email = values.email ?? '';
  let name = reset ? 'unused' : (values.name ?? '');
  let password: string;
  if (piped) {
    password = await readInput();
  } else {
    const prompter = openPrompter();
    try {
      email ||= await prompter.ask('Admin email: ');
      name ||= await prompter.ask('Your name: ');
      password = await prompter.ask(`Password (at least ${ADMIN_PASSWORD_MIN_LENGTH} characters, not shown): `, true);
      if ((await prompter.ask('Type it again: ', true)) !== password) {
        throw new Error('The two passwords do not match.');
      }
    } finally {
      prompter.close();
    }
  }

  const checked = adminAccountSchema.safeParse({ name, email, password });
  if (!checked.success) {
    throw new Error(checked.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('\n'));
  }

  const services = buildServices(loadEnv(), 'script');
  try {
    if (reset) {
      await services.identity.resetAdminPassword(checked.data.email, checked.data.password);
      console.log('New password set. The account is unlocked and signed out everywhere.');
    } else {
      await services.identity.createAdmin(checked.data);
      console.log(`Admin account created for ${checked.data.email}.`);
    }
  } finally {
    await services.close();
  }
});
