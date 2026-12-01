import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { id, inList, timestamps, timestamptz } from './columns';
import { users } from './identity.schema';
import { orders } from './orders.schema';

const KINDS = ['cod_collection', 'advance', 'balance', 'offline'] as const;
const METHODS = ['cash', 'upi_offline', 'bank_transfer', 'other'] as const;
const REFUND_STATUS = ['pending', 'approved', 'processed', 'rejected'] as const;

/** Never deleted: a wrong entry is voided. */
export const payments = pgTable(
  'payments',
  {
    id: id(),
    orderId: uuid('order_id').notNull().references(() => orders.id), // xmod
    userId: uuid('user_id').notNull().references(() => users.id), // xmod
    kind: text('kind', { enum: KINDS }).notNull(),
    method: text('method', { enum: METHODS }).notNull(),
    amountPaise: integer('amount_paise').notNull(),
    reference: text('reference'),
    receivedAt: timestamptz('received_at').notNull(),
    status: text('status', { enum: ['recorded', 'voided'] }).notNull().default('recorded'),
    voidedAt: timestamptz('voided_at'),
    voidReason: text('void_reason'),
    recordedBy: uuid('recorded_by').notNull().references(() => users.id), // xmod
    ...timestamps(),
  },
  (t) => [
    index('payments_order_idx').on(t.orderId),
    index('payments_user_idx').on(t.userId),
    index('payments_recorder_idx').on(t.recordedBy),
    index('payments_received_idx').on(t.receivedAt),
    check('payments_kind_check', sql`${t.kind} in (${inList(KINDS)})`),
    check('payments_method_check', sql`${t.method} in (${inList(METHODS)})`),
    check('payments_amount_check', sql`${t.amountPaise} > 0`),
    check('payments_status_check', sql`${t.status} in ('recorded', 'voided')`),
    check(
      'payments_void_check',
      sql`(${t.status} = 'voided') = (${t.voidedAt} is not null) and (${t.status} <> 'voided' or ${t.voidReason} is not null)`,
    ),
  ],
);

export const refunds = pgTable(
  'refunds',
  {
    id: id(),
    orderId: uuid('order_id').notNull().references(() => orders.id), // xmod
    paymentId: uuid('payment_id').references(() => payments.id),
    amountPaise: integer('amount_paise').notNull(),
    status: text('status', { enum: REFUND_STATUS }).notNull().default('pending'),
    reason: text('reason').notNull(),
    reference: text('reference'),
    recordedBy: uuid('recorded_by').notNull().references(() => users.id), // xmod
    processedAt: timestamptz('processed_at'),
    ...timestamps(),
  },
  (t) => [
    index('refunds_order_idx').on(t.orderId),
    index('refunds_payment_idx').on(t.paymentId),
    index('refunds_recorder_idx').on(t.recordedBy),
    check('refunds_amount_check', sql`${t.amountPaise} > 0`),
    check('refunds_status_check', sql`${t.status} in (${inList(REFUND_STATUS)})`),
  ],
);
