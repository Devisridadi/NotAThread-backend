import { randomBytes } from 'node:crypto';
import argon2 from 'argon2';

/** Argon2id with 19 MiB, 2 passes and 1 lane (ARCHITECTURE.md 4.1). Raise on production hardware. */
const OPTIONS = { type: argon2.argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

export const hashPassword = (password: string) => argon2.hash(password, OPTIONS);

let placeholder: Promise<string> | null = null;

/**
 * True when the password matches. With no stored hash the same work is still done, so the time taken
 * does not show whether an account exists.
 */
export async function verifyPassword(hash: string | null | undefined, password: string): Promise<boolean> {
  placeholder ??= hashPassword(randomBytes(32).toString('hex'));
  const matches = await argon2.verify(hash ?? (await placeholder), password).catch(() => false);
  return Boolean(hash) && matches;
}
