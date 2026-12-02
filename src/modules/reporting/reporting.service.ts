/**
 * Figures for the dashboard and reports. Order value, discounts and what is still owed belong to the day
 * an order was placed; money received and paid back belongs to the day it moved.
 */
import type { OrderStatus, PaymentMethod } from '@nat/contracts/enums';
import { ORDER_STATUSES } from '@nat/contracts/orders';
import type { Attention, AuditEntry, auditQuerySchema, CustomerTotals, ReportQuery, ReportSummary, SalesOrderRow } from '@nat/contracts/reporting';
import type { z } from 'zod';
import type { Database } from '../../core/db/database';
import * as repository from './reporting.repository';

const MONTH = new Intl.DateTimeFormat('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const number = (value: string | number | null | undefined) => Number(value ?? 0);

export function createReportingService(database: Database) {
  async function payments(query: ReportQuery) {
    const [byMethod, refunds] = await Promise.all([repository.collected(database.db, query), repository.refunded(database.db, query)]);
    const list = byMethod.map((row) => ({ method: row.method as PaymentMethod, paise: number(row.amount) }));
    return { byMethod: list, collectedPaise: list.reduce((sum, row) => sum + row.paise, 0), refundedPaise: number(refunds[0]?.amount) };
  }

  return {
    payments,

    async summary(query: ReportQuery): Promise<ReportSummary> {
      const [statuses, months, money, best] = await Promise.all([
        repository.ordersByStatus(database.db, query),
        repository.monthly(database.db, query),
        payments(query),
        repository.bestSellers(database.db, query, 20),
      ]);
      const byStatus = Object.fromEntries(ORDER_STATUSES.map((status) => [status, statuses.find((row) => row.status === status)?.orders ?? 0])) as Record<OrderStatus, number>;
      const live = statuses.filter((row) => row.status !== 'cancelled');
      const total = (key: 'gross' | 'discount' | 'total' | 'outstanding') => live.reduce((sum, row) => sum + number(row[key]), 0);
      return {
        orders: statuses.reduce((sum, row) => sum + row.orders, 0),
        byStatus,
        grossPaise: total('gross'),
        discountPaise: total('discount'),
        salesPaise: total('total'),
        outstandingPaise: total('outstanding'),
        ...money,
        bestSellers: best.map((row) => ({ product: row.product, quantity: row.quantity, revenuePaise: number(row.revenue) })),
        months: months.map((row) => ({ key: row.month, label: MONTH.format(new Date(`${row.month}-01T00:00:00Z`)), orders: row.orders, salesPaise: number(row.total) })),
      };
    },

    /** The orders behind a report, for the download (the latest 5,000). */
    async orders(query: ReportQuery): Promise<SalesOrderRow[]> {
      return (await repository.salesOrders(database.db, query, 5000)).map((row) => ({
        ref: row.ref,
        placedAt: new Date(row.placed_at).toISOString(),
        type: row.type as SalesOrderRow['type'],
        status: row.status as OrderStatus,
        discountPaise: row.discount_paise,
        totalPaise: row.total_paise,
        paidPaise: row.paid_paise,
        refundedPaise: row.refunded_paise,
        outstandingPaise: row.outstanding_paise,
        items: row.items,
      }));
    },

    async attention(): Promise<Attention> {
      const row = await repository.attention(database.db);
      return {
        newOrders: row.new_orders!,
        openRequests: row.open_requests!,
        pendingReviews: row.pending_reviews!,
        failedEmails: row.failed_emails!,
        lowStock: row.low_stock!,
        lowMaterials: row.low_materials!,
        newEnquiries: row.new_enquiries!,
      };
    },

    async customers(): Promise<CustomerTotals[]> {
      return (await repository.customerTotals(database.db)).map((row) => ({
        userId: row.user_id,
        orders: row.orders,
        spentPaise: number(row.spent_paise),
        duePaise: number(row.due_paise),
        requests: row.requests,
      }));
    },

    async audit(query: z.output<typeof auditQuerySchema>): Promise<{ items: AuditEntry[]; total: number }> {
      const { rows, total } = await repository.auditLog(database.db, query, query.page, query.pageSize);
      return {
        total,
        items: rows.map((row) => ({
          id: row.id,
          at: new Date(row.created_at).toISOString(),
          actor: row.actor,
          action: row.action,
          target: row.target,
          reason: row.reason,
          source: row.source ?? '',
        })),
      };
    },
  };
}
