import type { Tx } from '../db/database';

/** Each email the shop sends, with the facts its text needs. */
export type EmailRequest = {
  template: 'password_reset';
  to: string;
  data: { name: string; resetUrl: string; expiresAt: string };
  relatedEntityType: 'user';
  relatedEntityId: string;
};

export interface NotificationsPort {
  /** Records the email and queues it inside the caller's transaction. It is sent by the worker. */
  queueEmail(tx: Tx, request: EmailRequest): Promise<void>;
}
