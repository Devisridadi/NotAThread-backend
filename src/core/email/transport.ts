import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import nodemailer from 'nodemailer';
import type { Env } from '../config/env';
import type { Logger } from '../logger/logger';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface EmailTransport {
  send(message: EmailMessage): Promise<void>;
}

function smtpTransport(env: Env): EmailTransport {
  const transporter = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,
    // A deployed server never sends over an unencrypted connection.
    requireTLS: env.NODE_ENV === 'production' && !env.SMTP_SECURE,
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS ?? '' } : undefined,
    connectionTimeout: 15_000,
    socketTimeout: 30_000,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  return {
    async send(message) {
      await transporter.sendMail({ from: env.EMAIL_FROM, ...message });
    },
  };
}

/** Development only: each email becomes a text file you can open, so links can be followed. */
function fileTransport(folder: string, from: string, logger: Logger): EmailTransport {
  const directory = resolve(folder);
  return {
    async send(message) {
      await mkdir(directory, { recursive: true });
      const name = `${new Date().toISOString().replace(/[:.]/g, '-')}-${Math.random().toString(36).slice(2, 8)}.txt`;
      const file = join(directory, name);
      await writeFile(file, `From: ${from}\nTo: ${message.to}\nSubject: ${message.subject}\n\n${message.text}\n`, 'utf8');
      logger.info({ file }, 'email written to a file (nothing was sent)');
    },
  };
}

function consoleTransport(from: string): EmailTransport {
  return {
    async send(message) {
      process.stdout.write(
        `\n--- email (not sent) ---\nFrom: ${from}\nTo: ${message.to}\nSubject: ${message.subject}\n\n${message.text}\n---\n`,
      );
    },
  };
}

/** SMTP when it is set up. Otherwise, outside production only, a file or the console. */
export function createEmailTransport(env: Env, logger: Logger): EmailTransport {
  if (env.SMTP_HOST) return smtpTransport(env);
  if (env.NODE_ENV === 'production') {
    throw new Error('SMTP_HOST is required in production: emails would otherwise never arrive.');
  }
  return env.EMAIL_DEV_MODE === 'console'
    ? consoleTransport(env.EMAIL_FROM)
    : fileTransport(env.EMAIL_DEV_DIR, env.EMAIL_FROM, logger);
}
