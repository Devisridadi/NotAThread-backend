import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { citext, id, inList, timestamps, timestamptz } from './columns';
import { users } from './identity.schema';

const EMAIL_STATUS = ['queued', 'sent', 'failed', 'bounced'] as const;

export const notifications = pgTable(
  'notifications',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }), // xmod
    type: text('type').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    linkPath: text('link_path'),
    readAt: timestamptz('read_at'),
    ...timestamps(),
  },
  (t) => [index('notifications_user_read_idx').on(t.userId, t.readAt, t.createdAt.desc())],
);

/** The delivery log. It keeps the template, address, subject and outcome, never the message body. */
export const emailDeliveries = pgTable(
  'email_deliveries',
  {
    id: id(),
    template: text('template').notNull(),
    toEmail: citext('to_email').notNull(),
    subject: text('subject').notNull(),
    status: text('status', { enum: EMAIL_STATUS }).notNull().default('queued'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    /** The message facts, encrypted, kept only until it is sent, so the admin can send it again. */
    sealedPayload: text('sealed_payload'),
    relatedEntityType: text('related_entity_type'),
    relatedEntityId: text('related_entity_id'),
    sentAt: timestamptz('sent_at'),
    ...timestamps(),
  },
  (t) => [
    index('email_deliveries_status_idx').on(t.status, t.createdAt.desc()),
    index('email_deliveries_related_idx').on(t.relatedEntityType, t.relatedEntityId),
    check('email_deliveries_status_check', sql`${t.status} in (${inList(EMAIL_STATUS)})`),
    check('email_deliveries_attempts_check', sql`${t.attempts} >= 0`),
  ],
);
