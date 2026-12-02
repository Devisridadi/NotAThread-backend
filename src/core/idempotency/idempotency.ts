/** Makes a repeated request do its work once (ARCHITECTURE.md 0.8: Idempotency-Key). */
import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/database';
import { idempotencyKeys } from '../db/schema/core.schema';

const KEEP_MS = 24 * 60 * 60 * 1000;

export type Claim =
  /** First time: do the work, then call `finish`. */
  | { state: 'new' }
  /** Same key and same request seen before: answer with what was answered then. */
  | { state: 'replay'; status: number; body: unknown }
  /** Same key, different request. */
  | { state: 'mismatch' };

/**
 * Claims the key inside the caller's transaction. A second request with the same key waits here until the
 * first one commits, then replays its answer; if the first one fails, the claim disappears with its rollback.
 */
export async function claim(db: Db, input: { userId: string; route: string; key: string; requestHash: string }): Promise<Claim> {
  const inserted = await db
    .insert(idempotencyKeys)
    .values({ ...input, expiresAt: new Date(Date.now() + KEEP_MS) })
    .onConflictDoNothing()
    .returning({ key: idempotencyKeys.key });
  if (inserted.length > 0) return { state: 'new' };
  const [existing] = await db
    .select()
    .from(idempotencyKeys)
    .where(and(eq(idempotencyKeys.userId, input.userId), eq(idempotencyKeys.route, input.route), eq(idempotencyKeys.key, input.key)));
  if (!existing || existing.requestHash !== input.requestHash) return { state: 'mismatch' };
  if (existing.responseStatus === null) return { state: 'mismatch' };
  return { state: 'replay', status: existing.responseStatus, body: existing.responseBody };
}

export async function finish(db: Db, input: { userId: string; route: string; key: string; status: number; body: unknown }) {
  await db
    .update(idempotencyKeys)
    .set({ responseStatus: input.status, responseBody: input.body })
    .where(and(eq(idempotencyKeys.userId, input.userId), eq(idempotencyKeys.route, input.route), eq(idempotencyKeys.key, input.key)));
}

/** Looks without claiming: a request that was answered before can be answered again without any work. */
export async function peek(db: Db, input: { userId: string; route: string; key: string; requestHash: string }): Promise<Claim> {
  const [existing] = await db
    .select()
    .from(idempotencyKeys)
    .where(and(eq(idempotencyKeys.userId, input.userId), eq(idempotencyKeys.route, input.route), eq(idempotencyKeys.key, input.key)));
  if (!existing) return { state: 'new' };
  if (existing.requestHash !== input.requestHash || existing.responseStatus === null) return { state: 'mismatch' };
  return { state: 'replay', status: existing.responseStatus, body: existing.responseBody };
}
