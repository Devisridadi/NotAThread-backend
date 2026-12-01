import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';

/** The query builder, on the pool or inside a transaction. Repositories accept either. */
export type Db = NodePgDatabase;

export interface Tx {
  db: Db;
  /** Raw access on the same connection, so queued jobs join the transaction. */
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

export interface Database {
  db: Db;
  /** Runs `work` in one transaction. Serialisation failures and deadlocks are tried again. */
  withTx<T>(work: (tx: Tx) => Promise<T>): Promise<T>;
  ping(): Promise<void>;
  close(): Promise<void>;
}

const RETRYABLE = new Set(['40001', '40P01']);
const ATTEMPTS = 3;

/** The PostgreSQL error behind a failure, if there is one. The query builder wraps it in `cause`. */
export function pgError(error: unknown): { code: string; constraint?: string } | null {
  let current: unknown = error;
  for (let depth = 0; depth < 3 && current && typeof current === 'object'; depth += 1) {
    const { code, constraint, cause } = current as { code?: unknown; constraint?: string; cause?: unknown };
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return { code, constraint };
    current = cause;
  }
  return null;
}

/** True when a unique rule was broken, optionally one particular rule. */
export function isUniqueViolation(error: unknown, constraint?: string): boolean {
  const found = pgError(error);
  return found?.code === '23505' && (!constraint || found.constraint === constraint);
}

export function createDatabase(connectionString: string, maxConnections: number, onError: (code: string) => void): Database {
  const pool = new pg.Pool({
    connectionString,
    max: maxConnections,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 15_000,
    idle_in_transaction_session_timeout: 30_000,
  });
  // A lost idle connection must not stop the process.
  pool.on('error', (error) => onError((error as { code?: string }).code ?? error.name));
  const db = drizzle(pool);

  return {
    db,
    async withTx(work) {
      for (let attempt = 1; ; attempt += 1) {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const result = await work({ db: drizzle(client), query: (text, values) => client.query(text, values) });
          await client.query('COMMIT');
          return result;
        } catch (error) {
          await client.query('ROLLBACK').catch(() => undefined);
          if (attempt >= ATTEMPTS || !RETRYABLE.has(pgError(error)?.code ?? '')) throw error;
        } finally {
          client.release();
        }
      }
    },
    async ping() {
      await pool.query('select 1');
    },
    close: () => pool.end(),
  };
}
