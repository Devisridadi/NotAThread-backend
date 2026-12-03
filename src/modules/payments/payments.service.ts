/**
 * Money received and paid back. Entries are never deleted: a wrong one is voided with a reason. After every
 * change the order's paid and refunded figures are worked out again from the entries, in the same
 * transaction, and the order's own status is never touched (PRD 5.14).
 */
import { createHash } from 'node:crypto';
import { routes } from '@nat/contracts/routes';
import type { PaymentLedger, PaymentRecord, recordPaymentSchema, recordRefundSchema, RefundRecord, refundStatusSchema } from '@nat/contracts/payments';
import { paymentStatusOf, REFUND_TRANSITIONS } from '@nat/contracts/payments';
import type { z } from 'zod';
import type { Audit, RequestContext } from '../../core/audit/audit';
import type { Database, Tx } from '../../core/db/database';
import { AppError, conflict, invalid, notFound } from '../../core/errors/app-error';
import * as idempotency from '../../core/idempotency/idempotency';
import type { IdentityPort, PersonSummary } from '../../core/ports/identity.port';
import type { NoticeTemplate, NotificationsPort } from '../../core/ports/notifications.port';
import type { OrderAccount, OrdersPort } from '../../core/ports/orders.port';
import type { PaymentsPort } from '../../core/ports/payments.port';
import * as repository from './payments.repository';

export interface PaymentsDeps {
  database: Database;
  audit: Audit;
  orders: OrdersPort;
  identity: Pick<IdentityPort, 'people'>;
  notifications: NotificationsPort;
  appBaseUrl: string;
}

export interface Actor {
  userId: string;
  context: RequestContext;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY_PATTERN = /^[A-Za-z0-9_-]{8,100}$/;
const RECORD_ROUTE = 'POST /admin/payments';
const rupees = (paise: number) => `Rs. ${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

const toPayment = (row: repository.PaymentRow): PaymentRecord => ({
  id: row.id,
  orderId: row.orderId,
  kind: row.kind,
  method: row.method,
  amountPaise: row.amountPaise,
  reference: row.reference,
  receivedAt: row.receivedAt.toISOString(),
  status: row.status,
  recordedAt: row.createdAt.toISOString(),
  voidedAt: row.voidedAt?.toISOString() ?? null,
  voidReason: row.voidReason,
});

const toRefund = (row: repository.RefundRow): RefundRecord => ({
  id: row.id,
  orderId: row.orderId,
  paymentId: row.paymentId,
  amountPaise: row.amountPaise,
  status: row.status,
  reason: row.reason,
  reference: row.reference,
  createdAt: row.createdAt.toISOString(),
  processedAt: row.processedAt?.toISOString() ?? null,
});

const sum = (rows: { amountPaise: number }[]) => rows.reduce((total, row) => total + row.amountPaise, 0);

function figures(payments: repository.PaymentRow[], refunds: repository.RefundRow[]) {
  const paidPaise = sum(payments.filter((row) => row.status === 'recorded'));
  return {
    paidPaise,
    refundedPaise: sum(refunds.filter((row) => row.status === 'processed')),
    /** Refunds that are waiting also count against what is left to refund. */
    refundablePaise: Math.max(paidPaise - sum(refunds.filter((row) => row.status !== 'rejected')), 0),
  };
}

export type PaymentsService = ReturnType<typeof createPaymentsService>;

export function createPaymentsService(deps: PaymentsDeps) {
  const { database, audit, orders, identity, notifications } = deps;

  async function ledgerOf(account: OrderAccount): Promise<PaymentLedger> {
    const [payments, refunds] = await Promise.all([repository.paymentsOf(database.db, account.id), repository.refundsOf(database.db, account.id)]);
    const money = figures(payments, refunds);
    const cancelled = account.status === 'cancelled';
    return {
      orderId: account.id,
      orderRef: account.ref,
      totalPaise: account.totalPaise,
      ...money,
      balancePaise: cancelled ? 0 : Math.max(account.totalPaise - money.paidPaise, 0),
      paymentStatus: paymentStatusOf(account.totalPaise, money.paidPaise, money.refundedPaise),
      canRecordPayment: !cancelled && account.totalPaise > money.paidPaise,
      payments: payments.map(toPayment),
      refunds: refunds.map(toRefund),
    };
  }

  async function ledger(idOrRef: string): Promise<PaymentLedger> {
    const account = await orders.account(idOrRef);
    if (!account) throw notFound('That order was not found.');
    return ledgerOf(account);
  }

  async function held(tx: Tx, idOrRef: string) {
    const account = await orders.lockAccount(tx, idOrRef);
    if (!account) throw notFound('That order was not found.');
    const payments = await repository.paymentsOf(tx.db, account.id);
    const refunds = await repository.refundsOf(tx.db, account.id);
    return { account, money: figures(payments, refunds), payments };
  }

  /** Works the order's figures out again from its entries. */
  async function settle(tx: Tx, orderId: string) {
    const money = figures(await repository.paymentsOf(tx.db, orderId), await repository.refundsOf(tx.db, orderId));
    await orders.saveTotals(tx, orderId, { paidPaise: money.paidPaise, refundedPaise: money.refundedPaise });
  }

  /** The customer is told the amount and nothing else. */
  async function tell(tx: Tx, account: OrderAccount, person: PersonSummary | undefined, template: NoticeTemplate, title: string, body: string) {
    const path = account.type === 'custom' ? routes.customOrders.detail(account.ref) : routes.orders.detail(account.ref);
    await notifications.notify(tx, { userId: account.userId, type: template, title, body, linkPath: path });
    if (!person?.email) return;
    await notifications.queueEmail(tx, {
      template,
      to: person.email,
      data: { subject: `${title}: ${account.ref}`, name: person.name, lines: [body], linkUrl: new URL(path, deps.appBaseUrl).toString(), linkLabel: 'See your order' },
      relatedEntityType: 'order',
      relatedEntityId: account.id,
    });
  }

  async function ownerOf(idOrRef: string) {
    const account = await orders.account(idOrRef);
    if (!account) throw notFound('That order was not found.');
    return (await identity.people([account.userId])).get(account.userId);
  }

  const port: PaymentsPort = {
    async recordForNewOrder(tx, { orderId, amountPaise, method, reference, actorUserId, context }) {
      const { account, money } = await held(tx, orderId);
      const balance = Math.max(account.totalPaise - money.paidPaise, 0);
      if (amountPaise > balance) throw invalid(`The amount received cannot be more than ${rupees(balance)}.`, [{ field: 'payment.amountPaise', issue: `The amount received cannot be more than ${rupees(balance)}.` }]);
      const kind = amountPaise === balance ? 'offline' : 'advance';
      const payment = await repository.insertPayment(tx.db, {
        orderId: account.id,
        userId: account.userId,
        kind,
        method,
        amountPaise,
        reference,
        receivedAt: new Date(),
        recordedBy: actorUserId,
      });
      await settle(tx, account.id);
      await audit.record(tx, { actorUserId, actorRole: 'admin', action: 'payment.recorded', entityType: 'order', entityId: account.id, after: { paymentId: payment.id, kind, method, amountPaise } }, context);
    },
    async statement(orderId) {
      const [payments, refunds] = await Promise.all([repository.paymentsOf(database.db, orderId), repository.refundsOf(database.db, orderId)]);
      return {
        payments: payments.filter((row) => row.status === 'recorded').map((row) => ({ receivedAt: row.receivedAt, kind: row.kind, method: row.method, amountPaise: row.amountPaise })),
        refunds: refunds.flatMap((row) => (row.status === 'processed' && row.processedAt ? [{ processedAt: row.processedAt, amountPaise: row.amountPaise }] : [])),
      };
    },
    async openRefundForCancellation(tx, { orderId, actorUserId, actorRole }) {
      const money = figures(await repository.paymentsOf(tx.db, orderId), await repository.refundsOf(tx.db, orderId));
      if (money.refundablePaise === 0) return 0;
      const refund = await repository.insertRefund(tx.db, {
        orderId,
        amountPaise: money.refundablePaise,
        status: 'pending',
        reason: 'The order was cancelled after money was received.',
        recordedBy: actorUserId,
      });
      await audit.record(tx, { actorUserId, actorRole, action: 'refund.opened', entityType: 'order', entityId: orderId, after: { refundId: refund.id, amountPaise: refund.amountPaise } });
      return refund.amountPaise;
    },
  };

  return {
    port,
    ledger,

    async record(input: z.output<typeof recordPaymentSchema>, key: string | undefined, actor: Actor): Promise<PaymentLedger> {
      if (!key || !KEY_PATTERN.test(key)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'The Idempotency-Key header is missing or not valid.', [{ field: 'Idempotency-Key', issue: 'required' }]);
      }
      const receivedAt = new Date(input.receivedAt);
      if (receivedAt.getTime() > Date.now() + 24 * 60 * 60 * 1000) throw invalid('The date received cannot be in the future.', [{ field: 'receivedAt', issue: 'The date received cannot be in the future.' }]);
      const person = await ownerOf(input.orderId);
      const claim = { userId: actor.userId, route: RECORD_ROUTE, key, requestHash: createHash('sha256').update(JSON.stringify(input)).digest('hex') };
      const orderId = await database.withTx(async (tx) => {
        const claimed = await idempotency.claim(tx.db, claim);
        if (claimed.state === 'mismatch') throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'This request key was already used for a different payment.');
        if (claimed.state === 'replay') return (claimed.body as { orderId: string }).orderId;
        const { account, money } = await held(tx, input.orderId);
        if (account.status === 'cancelled') throw conflict('This order was cancelled, so no payment can be added to it.');
        const balance = Math.max(account.totalPaise - money.paidPaise, 0);
        if (input.amountPaise > balance) throw conflict(balance === 0 ? 'This order is already paid in full.' : `Only ${rupees(balance)} is left to pay.`);
        const payment = await repository.insertPayment(tx.db, {
          orderId: account.id,
          userId: account.userId,
          kind: input.kind,
          method: input.method,
          amountPaise: input.amountPaise,
          reference: input.reference,
          receivedAt,
          recordedBy: actor.userId,
        });
        await settle(tx, account.id);
        await audit.record(tx, { actorUserId: actor.userId, actorRole: 'admin', action: 'payment.recorded', entityType: 'order', entityId: account.id, after: { paymentId: payment.id, kind: input.kind, method: input.method, amountPaise: input.amountPaise } }, actor.context);
        const left = balance - input.amountPaise;
        await tell(tx, account, person, 'payment_recorded', 'Payment received', `We received ${rupees(input.amountPaise)} for order ${account.ref}. ${left === 0 ? 'It is now paid in full.' : `${rupees(left)} is left to pay.`}`);
        await idempotency.finish(tx.db, { userId: actor.userId, route: RECORD_ROUTE, key, status: 201, body: { orderId: account.id } });
        return account.id;
      });
      return ledger(orderId);
    },

    /** For a payment entered by mistake: it stays in the record, marked, with the reason. */
    async void(paymentId: string, reason: string, actor: Actor): Promise<PaymentLedger> {
      const found = UUID.test(paymentId) ? await repository.findPayment(database.db, paymentId) : null;
      if (!found) throw notFound('That payment was not found.');
      const person = await ownerOf(found.orderId);
      await database.withTx(async (tx) => {
        const { account, money, payments } = await held(tx, found.orderId);
        const payment = payments.find((row) => row.id === paymentId)!;
        if (payment.status === 'voided') throw conflict('That payment was already voided.');
        if (money.refundablePaise < payment.amountPaise) throw conflict('Refunds are recorded against this money. Reject or correct them first.');
        await repository.updatePayment(tx.db, payment.id, { status: 'voided', voidedAt: new Date(), voidReason: reason });
        await settle(tx, account.id);
        await audit.record(tx, { actorUserId: actor.userId, actorRole: 'admin', action: 'payment.voided', entityType: 'order', entityId: account.id, before: { paymentId, amountPaise: payment.amountPaise, status: 'recorded' }, after: { status: 'voided' }, reason }, actor.context);
        await tell(tx, account, person, 'payment_recorded', 'Payment record corrected', `The record of ${rupees(payment.amountPaise)} for order ${account.ref} was entered by mistake and has been removed from your total.`);
      });
      return ledger(found.orderId);
    },

    async refund(input: z.output<typeof recordRefundSchema>, actor: Actor): Promise<PaymentLedger> {
      const person = await ownerOf(input.orderId);
      const orderId = await database.withTx(async (tx) => {
        const { account, money, payments } = await held(tx, input.orderId);
        if (input.paymentId && !payments.some((row) => row.id === input.paymentId && row.status === 'recorded')) {
          throw invalid('That payment is not on this order.', [{ field: 'paymentId', issue: 'That payment is not on this order.' }]);
        }
        if (input.amountPaise > money.refundablePaise) {
          throw conflict(money.refundablePaise === 0 ? 'There is no received money left to refund.' : `A refund can be at most ${rupees(money.refundablePaise)}.`);
        }
        const refund = await repository.insertRefund(tx.db, {
          orderId: account.id,
          paymentId: input.paymentId,
          amountPaise: input.amountPaise,
          status: input.status,
          reason: input.reason,
          reference: input.reference,
          recordedBy: actor.userId,
          processedAt: input.status === 'processed' ? new Date() : null,
        });
        await settle(tx, account.id);
        await audit.record(tx, { actorUserId: actor.userId, actorRole: 'admin', action: 'refund.recorded', entityType: 'order', entityId: account.id, after: { refundId: refund.id, amountPaise: refund.amountPaise, status: refund.status }, reason: input.reason }, actor.context);
        await tell(tx, account, person, 'refund_updated', 'Refund update', `A refund of ${rupees(refund.amountPaise)} for order ${account.ref} is ${refund.status === 'processed' ? 'paid back' : refund.status}.`);
        return account.id;
      });
      return ledger(orderId);
    },

    async moveRefund(refundId: string, input: z.output<typeof refundStatusSchema>, actor: Actor): Promise<PaymentLedger> {
      const found = UUID.test(refundId) ? await repository.findRefund(database.db, refundId) : null;
      if (!found) throw notFound('That refund was not found.');
      const person = await ownerOf(found.orderId);
      await database.withTx(async (tx) => {
        const { account } = await held(tx, found.orderId);
        const refund = (await repository.findRefund(tx.db, refundId))!;
        if (!REFUND_TRANSITIONS[refund.status].includes(input.status)) {
          throw new AppError(409, 'INVALID_STATE_TRANSITION', `A refund that is ${refund.status} cannot become ${input.status}.`);
        }
        await repository.updateRefund(tx.db, refund.id, {
          status: input.status,
          reference: input.reference ?? refund.reference,
          processedAt: input.status === 'processed' ? new Date() : null,
        });
        await settle(tx, account.id);
        await audit.record(tx, { actorUserId: actor.userId, actorRole: 'admin', action: 'refund.status_changed', entityType: 'order', entityId: account.id, before: { refundId, status: refund.status }, after: { status: input.status }, reason: input.reason }, actor.context);
        await tell(tx, account, person, 'refund_updated', 'Refund update', `A refund of ${rupees(refund.amountPaise)} for order ${account.ref} is ${input.status === 'processed' ? 'paid back' : input.status}.`);
      });
      return ledger(found.orderId);
    },
  };
}
