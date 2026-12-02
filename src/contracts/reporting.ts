/** Dashboard, reports, customers' totals and the audit log (PRD 5.18). Read from the reporting views. */
import { z } from 'zod';
import type { IsoDateTime, Paise, Uuid } from './entities';
import type { OrderStatus, OrderType, PaymentMethod } from './enums';

export const reportQuerySchema = z.object({
  /** Days in India, both included. */
  from: z.union([z.iso.date(), z.literal('')]).optional().transform((value) => value || undefined),
  to: z.union([z.iso.date(), z.literal('')]).optional().transform((value) => value || undefined),
  type: z.union([z.enum(['regular', 'custom']), z.literal('')]).optional().transform((value) => value || undefined),
});
export type ReportQuery = z.output<typeof reportQuerySchema>;

export interface MonthTotal {
  /** YYYY-MM. */
  key: string;
  label: string;
  orders: number;
  salesPaise: Paise;
}

export interface BestSeller {
  product: string;
  quantity: number;
  revenuePaise: Paise;
}

export interface ReportSummary {
  /** Orders placed in the period, cancelled ones included. */
  orders: number;
  byStatus: Record<OrderStatus, number>;
  /** The following four cover orders placed in the period that were not cancelled. */
  grossPaise: Paise;
  discountPaise: Paise;
  salesPaise: Paise;
  outstandingPaise: Paise;
  /** Money received, and paid back, on days in the period. */
  collectedPaise: Paise;
  refundedPaise: Paise;
  byMethod: { method: PaymentMethod; paise: Paise }[];
  bestSellers: BestSeller[];
  months: MonthTotal[];
}

export interface SalesOrderRow {
  ref: string;
  placedAt: IsoDateTime;
  type: OrderType;
  status: OrderStatus;
  discountPaise: Paise;
  totalPaise: Paise;
  paidPaise: Paise;
  refundedPaise: Paise;
  outstandingPaise: Paise;
  items: string;
}

/** What waits for the admin now. */
export interface Attention {
  newOrders: number;
  openRequests: number;
  pendingReviews: number;
  failedEmails: number;
  lowStock: number;
  lowMaterials: number;
  newEnquiries: number;
}

export interface CustomerTotals {
  userId: Uuid;
  orders: number;
  /** Money received less money paid back. */
  spentPaise: Paise;
  duePaise: Paise;
  requests: number;
}

export const AUDIT_AREAS = ['signin', 'sales', 'stock', 'website'] as const;
export type AuditArea = (typeof AUDIT_AREAS)[number];

/** The start of an action name, such as "order" in "order.status_changed". */
export const AUDIT_AREA_PREFIXES: Record<AuditArea, string[]> = {
  signin: ['auth'],
  sales: ['order', 'payment', 'refund', 'quotation', 'request', 'customer'],
  stock: ['inventory', 'material'],
  website: ['content', 'review', 'settings', 'enquiry', 'product', 'collection', 'subcategory', 'promotion', 'service_area', 'delivery_rules', 'email', 'file'],
};

export const auditQuerySchema = z.object({
  entityType: z.string().max(40).optional(),
  actor: z.uuid().optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  page: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1).max(10_000)).default(1),
  pageSize: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1).max(200)).default(100),
});

export interface AuditEntry {
  id: Uuid;
  at: IsoDateTime;
  actor: string;
  action: string;
  /** The order or request number, product name or kind of record changed. */
  target: string;
  reason: string | null;
  /** A short mark of where the request came from; the address itself is not stored. */
  source: string;
}
