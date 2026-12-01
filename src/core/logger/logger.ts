import pino from 'pino';
import { pgError } from '../db/database';

export type Logger = pino.Logger;

const SECRET_KEYS = [
  'password', 'currentPassword', 'newPassword', 'passwordHash', 'token', 'tokenHash', 'csrfToken', 'authorization',
  'cookie', 'set-cookie', 'mobile', 'mobileE164', 'phone', 'phoneE164', 'email', 'toEmail', 'to', 'payload',
  'resetUrl', 'secret', 'code', 'codeVerifier', 'clientSecret',
];

/** Paths hidden at the top level and one or two levels down. `error.code` stays readable. */
const REDACT = SECRET_KEYS.flatMap((key) => {
  const quoted = /^[a-zA-Z]+$/.test(key) ? `.${key}` : `["${key}"]`;
  const top = quoted.startsWith('.') ? key : quoted;
  const paths = [top, `*${quoted}`, `*.*${quoted}`];
  return key === 'code' ? [top] : paths;
});

export function createLogger(level: string, destination?: pino.DestinationStream): Logger {
  return pino(
    { level, base: undefined, redact: { paths: REDACT, censor: '[hidden]' }, timestamp: pino.stdTimeFunctions.isoTime },
    destination,
  );
}

const EMAIL = /[^\s<>"']+@[^\s<>"']+/g;
const LONG_NUMBER = /\+?\d{8,}/g;

/** Free text from a failure, with anything that looks like an address or a phone number removed. */
export const scrub = (text: string) => text.replace(EMAIL, '[email]').replace(LONG_NUMBER, '[number]').slice(0, 300);

/**
 * What may be logged about a failure. Database errors give only their code and rule name, because
 * their messages repeat the values that were sent.
 */
export function describeError(error: unknown): Record<string, unknown> {
  const database = pgError(error);
  if (database) return { type: 'database', errorCode: database.code, constraint: database.constraint };
  if (!(error instanceof Error)) return { type: 'unknown' };
  return {
    type: error.name,
    message: scrub(error.message),
    // The lines that say where it happened; the first lines repeat the message.
    stack: error.stack?.split('\n').filter((line) => line.trimStart().startsWith('at ')).slice(0, 8),
  };
}
