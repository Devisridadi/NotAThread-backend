import { sql } from 'drizzle-orm';
import { check, date, index, integer, jsonb, pgTable, primaryKey, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { collections, products } from './catalog.schema';
import { createdAt, id, inList, timestamps, timestamptz } from './columns';
import { fileAssets } from './files.schema';
import { users } from './identity.schema';

const STATUS = ['submitted', 'under_review', 'quoted', 'accepted', 'rejected', 'expired', 'withdrawn'] as const;
const QUOTE_STATUS = ['draft', 'sent', 'accepted', 'rejected', 'expired', 'superseded'] as const;

export const customRequests = pgTable(
  'custom_requests',
  {
    id: id(),
    ref: text('ref').notNull().default(sql`next_custom_ref()`),
    kind: text('kind', { enum: ['custom', 'bulk'] }).notNull(),
    userId: uuid('user_id').notNull().references(() => users.id), // xmod
    status: text('status', { enum: STATUS }).notNull().default('submitted'),
    productId: uuid('product_id').references(() => products.id), // xmod
    collectionId: uuid('collection_id').references(() => collections.id), // xmod
    description: text('description').notNull(),
    quantity: integer('quantity').notNull().default(1),
    requestedSize: text('requested_size'),
    preferredColours: text('preferred_colours'),
    designPreferences: text('design_preferences'),
    namesOrMessages: text('names_or_messages'),
    neededByDate: date('needed_by_date'),
    contactPhoneE164: text('contact_phone_e164').notNull(),
    extra: jsonb('extra').notNull().default({}),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('custom_requests_ref_key').on(t.ref),
    index('custom_requests_user_status_idx').on(t.userId, t.status),
    index('custom_requests_status_idx').on(t.status, t.createdAt),
    index('custom_requests_product_idx').on(t.productId),
    index('custom_requests_collection_idx').on(t.collectionId),
    check('custom_requests_ref_check', sql`${t.ref} ~ '^NAT-CUS-[0-9]{6,}$'`),
    check('custom_requests_kind_check', sql`${t.kind} in ('custom', 'bulk')`),
    check('custom_requests_status_check', sql`${t.status} in (${inList(STATUS)})`),
    check('custom_requests_quantity_check', sql`${t.quantity} > 0`),
  ],
);

export const requestAttachments = pgTable(
  'request_attachments',
  {
    requestId: uuid('request_id').notNull().references(() => customRequests.id),
    fileId: uuid('file_id').notNull().references(() => fileAssets.id), // xmod
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.requestId, t.fileId] }), index('request_attachments_file_idx').on(t.fileId)],
);

/** Immutable once it is no longer a draft (D8); a database trigger enforces this. */
export const quotationVersions = pgTable(
  'quotation_versions',
  {
    id: id(),
    requestId: uuid('request_id').notNull().references(() => customRequests.id),
    version: integer('version').notNull(),
    status: text('status', { enum: QUOTE_STATUS }).notNull().default('draft'),
    amountPaise: integer('amount_paise').notNull(),
    discountPaise: integer('discount_paise').notNull().default(0),
    description: text('description').notNull(),
    customerNote: text('customer_note'),
    validUntil: timestamptz('valid_until'),
    sentAt: timestamptz('sent_at'),
    respondedAt: timestamptz('responded_at'),
    respondedByUserId: uuid('responded_by_user_id').references(() => users.id), // xmod
    createdByAdminId: uuid('created_by_admin_id').notNull().references(() => users.id), // xmod
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('quotation_versions_request_version_key').on(t.requestId, t.version),
    // At most one open offer and one accepted offer for each request.
    uniqueIndex('quotation_versions_one_sent_key').on(t.requestId).where(sql`${t.status} = 'sent'`),
    uniqueIndex('quotation_versions_one_accepted_key').on(t.requestId).where(sql`${t.status} = 'accepted'`),
    index('quotation_versions_responder_idx').on(t.respondedByUserId),
    index('quotation_versions_admin_idx').on(t.createdByAdminId),
    check('quotation_versions_status_check', sql`${t.status} in (${inList(QUOTE_STATUS)})`),
    check('quotation_versions_version_check', sql`${t.version} > 0`),
    check(
      'quotation_versions_money_check',
      sql`${t.amountPaise} >= 0 and ${t.discountPaise} >= 0 and ${t.discountPaise} <= ${t.amountPaise}`,
    ),
    check('quotation_versions_sent_check', sql`${t.status} = 'draft' or ${t.sentAt} is not null`),
  ],
);

/** Visible to the customer. */
export const requestMessages = pgTable(
  'request_messages',
  {
    id: id(),
    requestId: uuid('request_id').notNull().references(() => customRequests.id),
    authorUserId: uuid('author_user_id').notNull().references(() => users.id), // xmod
    authorRole: text('author_role', { enum: ['customer', 'admin'] }).notNull(),
    body: text('body').notNull(),
    attachmentFileIds: uuid('attachment_file_ids').array().notNull().default(sql`'{}'::uuid[]`),
    ...timestamps(),
  },
  (t) => [
    index('request_messages_request_idx').on(t.requestId, t.createdAt),
    index('request_messages_author_idx').on(t.authorUserId),
    check('request_messages_role_check', sql`${t.authorRole} in ('customer', 'admin')`),
  ],
);

/** Internal only, never shown to customers. */
export const requestNotes = pgTable(
  'request_notes',
  {
    id: id(),
    requestId: uuid('request_id').notNull().references(() => customRequests.id),
    authorUserId: uuid('author_user_id').notNull().references(() => users.id), // xmod
    body: text('body').notNull(),
    ...timestamps(),
  },
  (t) => [index('request_notes_request_idx').on(t.requestId), index('request_notes_author_idx').on(t.authorUserId)],
);

/** What happened to a request, for the history on the admin screen. Only ever added to. */
export const requestEvents = pgTable(
  'request_events',
  {
    id: id(),
    requestId: uuid('request_id').notNull().references(() => customRequests.id),
    actorUserId: uuid('actor_user_id').references(() => users.id), // xmod
    actorRole: text('actor_role', { enum: ['customer', 'admin', 'system'] }).notNull(),
    title: text('title').notNull(),
    detail: text('detail'),
    createdAt: createdAt(),
  },
  (t) => [
    index('request_events_request_idx').on(t.requestId, t.createdAt),
    index('request_events_actor_idx').on(t.actorUserId),
    check('request_events_role_check', sql`${t.actorRole} in ('customer', 'admin', 'system')`),
  ],
);
