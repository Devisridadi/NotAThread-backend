import type { Role } from '@nat/contracts/enums';
import type { Tx } from '../db/database';
import { auditLogs } from '../db/schema/core.schema';

/** Where a request came from, for sessions and the audit trail. */
export interface RequestContext {
  requestId: string;
  /** A keyed hash: the address itself is not stored. */
  ipHash: string;
  userAgent: string;
}

export interface AuditEntry {
  actorUserId: string | null;
  actorRole: Role | 'system';
  /** For example `auth.login` or `order.status_changed`. */
  action: string;
  entityType: string;
  entityId: string | null;
  before?: object;
  after?: object;
  reason?: string;
}

export interface Audit {
  /** Writes one row in the caller's transaction (D14). Never pass passwords, tokens or full contact details. */
  record(tx: Tx, entry: AuditEntry, context?: RequestContext): Promise<void>;
}

export function createAudit(): Audit {
  return {
    async record(tx, entry, context) {
      await tx.db.insert(auditLogs).values({
        ...entry,
        before: entry.before ?? null,
        after: entry.after ?? null,
        reason: entry.reason ?? null,
        requestId: context?.requestId ?? null,
        ipHash: context?.ipHash ?? null,
      });
    },
  };
}
