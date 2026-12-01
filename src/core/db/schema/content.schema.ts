import { sql } from 'drizzle-orm';
import { check, index, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { citext, createdAt, id, timestamps, timestamptz } from './columns';
import { users } from './identity.schema';

export const contentBlocks = pgTable(
  'content_blocks',
  {
    id: id(),
    key: text('key').notNull(),
    data: jsonb('data').notNull(),
    updatedBy: uuid('updated_by').references(() => users.id), // xmod
    ...timestamps(),
  },
  (t) => [uniqueIndex('content_blocks_key_key').on(t.key), index('content_blocks_editor_idx').on(t.updatedBy)],
);

export const siteSettings = pgTable('site_settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  createdAt: createdAt(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
});

export const contactEnquiries = pgTable(
  'contact_enquiries',
  {
    id: id(),
    name: text('name').notNull(),
    email: citext('email').notNull(),
    phone: text('phone'),
    subject: text('subject').notNull().default(''),
    message: text('message').notNull(),
    status: text('status', { enum: ['new', 'replied', 'closed'] }).notNull().default('new'),
    ...timestamps(),
  },
  (t) => [
    index('contact_enquiries_status_idx').on(t.status, t.createdAt.desc()),
    check('contact_enquiries_status_check', sql`${t.status} in ('new', 'replied', 'closed')`),
  ],
);

/** The admin's private notes on an enquiry. */
export const enquiryNotes = pgTable(
  'enquiry_notes',
  {
    id: id(),
    enquiryId: uuid('enquiry_id').notNull().references(() => contactEnquiries.id, { onDelete: 'cascade' }),
    authorUserId: uuid('author_user_id').notNull().references(() => users.id), // xmod
    body: text('body').notNull(),
    ...timestamps(),
  },
  (t) => [index('enquiry_notes_enquiry_idx').on(t.enquiryId), index('enquiry_notes_author_idx').on(t.authorUserId)],
);
