/** Customer notifications (checked by polling, D2) and the admin's email delivery log. */
import { z } from 'zod';
import type { IsoDateTime, Uuid } from './entities';

/** How often an open page asks for the unread count. */
export const NOTIFICATION_POLL_MS = 45_000;

export interface UnreadCount {
  unread: number;
}

export type EmailStatus = 'queued' | 'sent' | 'failed' | 'bounced';

export interface EmailLogEntry {
  id: Uuid;
  at: IsoDateTime;
  template: string;
  /** Shortened, for example a•••@example.com. */
  to: string;
  subject: string;
  status: EmailStatus;
  attempts: number;
  error: string | null;
  /** The order or request number named in the subject. */
  relatedRef: string | null;
  canRetry: boolean;
}

export const emailLogQuerySchema = z.object({
  status: z.enum(['queued', 'sent', 'failed', 'bounced']).optional(),
  page: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1).max(10_000)).default(1),
  pageSize: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1).max(200)).default(50),
});
