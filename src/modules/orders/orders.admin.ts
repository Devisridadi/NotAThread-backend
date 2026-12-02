/** What the admin does with orders: search, status moves, delivery details, notes and cancellation. */
import type { AdminOrder, AdminOrderListItem } from '@nat/contracts/orders';
import { confirmationBlock, FINAL_STATUSES, ORDER_TRANSITIONS } from '@nat/contracts/orders';
import type { adminCancelSchema, adminOrderQuerySchema, deliveryUpdateSchema, statusChangeSchema } from '@nat/contracts/orders';
import type { OrderStatus } from '@nat/contracts/enums';
import { paymentStatusOf } from '@nat/contracts/payments';
import type { z } from 'zod';
import type { RequestContext } from '../../core/audit/audit';
import type { Tx } from '../../core/db/database';
import { AppError, invalid, notFound } from '../../core/errors/app-error';
import * as repository from './orders.repository';
import { isDeliveryPending, toAdminOrder, toListItem } from './orders.mapper';
import type { OrdersDeps, OrdersService } from './orders.service';

export interface Actor {
  userId: string;
  context: RequestContext;
}

export function createOrdersAdmin(deps: OrdersDeps, customer: OrdersService) {
  const { database, audit, catalog, identity } = deps;

  async function view(row: repository.OrderRow, db = database.db): Promise<AdminOrder> {
    const [items, history, notes, delivery, people] = await Promise.all([
      repository.itemsOf(db, [row.id]),
      repository.historyOf(db, row.id),
      repository.notesOf(db, row.id),
      repository.deliveryOf(db, row.id),
      identity.people([row.userId]),
    ]);
    const variants = await catalog.variants(items.flatMap((item) => (item.variantId ? [item.variantId] : [])));
    const person = people.get(row.userId);
    return toAdminOrder(row, {
      items,
      history,
      notes,
      delivery,
      customer: { id: row.userId, name: person?.name ?? 'Unknown customer', email: person?.email ?? '', phoneE164: person?.mobileE164 ?? null },
      allReadyMade: items.length > 0 && items.every((item) => variants.find((variant) => variant.variantId === item.variantId)?.fulfilmentType === 'ready_made'),
    });
  }

  const lock = async (tx: Tx, idOrRef: string) => {
    const row = await repository.lockOrder(tx.db, repository.byIdOrRef(idOrRef));
    if (!row) throw notFound('That order was not found.');
    return row;
  };

  /** What the customer is told when an order moves. Confirmation, dispatch and delivery are also emailed. */
  const NEWS: Partial<Record<OrderStatus, { title: string; body: (ref: string) => string; email: boolean }>> = {
    confirmed: { title: 'Order confirmed', body: (ref) => `Order ${ref} is confirmed.`, email: true },
    in_production: { title: 'We are making your order', body: (ref) => `Order ${ref} is being made.`, email: false },
    quality_check: { title: 'Quality check', body: (ref) => `Order ${ref} is being checked.`, email: false },
    ready_for_delivery: { title: 'Ready for delivery', body: (ref) => `Order ${ref} is ready for delivery.`, email: false },
    out_for_delivery: { title: 'Out for delivery', body: (ref) => `Order ${ref} is on its way.`, email: true },
    delivered: { title: 'Delivered', body: (ref) => `Order ${ref} was delivered. You can now review it.`, email: true },
  };

  return {
    async receipt(idOrRef: string) {
      const row = await repository.findOrder(database.db, repository.byIdOrRef(idOrRef));
      if (!row) throw notFound('That order was not found.');
      return customer.receipts.address(row);
    },

    async list(query: z.output<typeof adminOrderQuerySchema>): Promise<{ items: AdminOrderListItem[]; total: number }> {
      const userIds = query.q ? await identity.searchPeople(query.q) : [];
      const { rows, total } = await repository.listForAdmin(
        database.db,
        { type: query.type, customer: query.customer, status: query.status, paymentStatus: query.paymentStatus, from: query.from, to: query.to, q: query.q, userIds },
        query.page,
        query.pageSize,
      );
      const [items, people] = await Promise.all([
        repository.itemsOf(database.db, rows.map((row) => row.id)),
        identity.people(rows.map((row) => row.userId)),
      ]);
      return {
        items: rows.map((row) => toListItem(row, items.filter((item) => item.orderId === row.id), people.get(row.userId)?.name ?? 'Unknown customer')),
        total,
      };
    },

    /** The same list, with each order complete, from a handful of queries (for the dashboard and order lists). */
    async listFull(query: z.output<typeof adminOrderQuerySchema>): Promise<{ items: AdminOrder[]; total: number }> {
      const userIds = query.q ? await identity.searchPeople(query.q) : [];
      const { rows, total } = await repository.listForAdmin(
        database.db,
        { type: query.type, customer: query.customer, status: query.status, paymentStatus: query.paymentStatus, from: query.from, to: query.to, q: query.q, userIds },
        query.page,
        query.pageSize,
      );
      const ids = rows.map((row) => row.id);
      const items = await repository.itemsOf(database.db, ids);
      const history = await repository.historiesOf(database.db, ids);
      const notes = await repository.notesOfMany(database.db, ids);
      const deliveries = await repository.deliveriesOf(database.db, ids);
      const people = await identity.people(rows.map((row) => row.userId));
      const variants = await catalog.variants(items.flatMap((item) => (item.variantId ? [item.variantId] : [])));
      return {
        total,
        items: rows.map((row) => {
          const mine = items.filter((item) => item.orderId === row.id);
          const person = people.get(row.userId);
          return toAdminOrder(row, {
            items: mine,
            history: history.filter((item) => item.orderId === row.id),
            notes: notes.filter((item) => item.orderId === row.id),
            delivery: deliveries.find((item) => item.orderId === row.id) ?? null,
            customer: { id: row.userId, name: person?.name ?? 'Unknown customer', email: person?.email ?? '', phoneE164: person?.mobileE164 ?? null },
            allReadyMade: mine.length > 0 && mine.every((item) => variants.find((variant) => variant.variantId === item.variantId)?.fulfilmentType === 'ready_made'),
          });
        }),
      };
    },

    async get(idOrRef: string): Promise<AdminOrder> {
      const row = await repository.findOrder(database.db, repository.byIdOrRef(idOrRef));
      if (!row) throw notFound('That order was not found.');
      return view(row);
    },

    /** One step along the status machine. Cancelling is a separate request. */
    async changeStatus(idOrRef: string, input: z.output<typeof statusChangeSchema>, actor: Actor): Promise<AdminOrder> {
      const owner = await repository.findOrder(database.db, repository.byIdOrRef(idOrRef));
      const person = owner ? (await identity.people([owner.userId])).get(owner.userId) : undefined;
      const done = await database.withTx(async (tx) => {
        const order = await lock(tx, idOrRef);
        const allowed = ORDER_TRANSITIONS[order.status];
        if (!allowed.includes(input.toStatus)) {
          throw new AppError(
            409,
            'INVALID_STATE_TRANSITION',
            FINAL_STATUSES.includes(order.status)
              ? `This order is ${order.status} and cannot change any more.`
              : `An order that is ${order.status.replaceAll('_', ' ')} cannot move to ${input.toStatus.replaceAll('_', ' ')}.`,
            [{ field: 'toStatus', issue: `allowed_${allowed.join('_') || 'none'}` }],
          );
        }
        if (input.toStatus === 'confirmed') {
          const blocked = confirmationBlock({ ...order, deliveryPending: isDeliveryPending(order) });
          if (blocked) throw new AppError(409, 'INVALID_STATE_TRANSITION', blocked, [{ field: 'toStatus', issue: 'payment_or_delivery_charge' }]);
        }
        const now = new Date();
        const stamps: repository.OrderUpdate = {
          status: input.toStatus,
          ...(input.toStatus === 'confirmed' ? { confirmedAt: now } : {}),
          ...(input.toStatus === 'in_production' && !order.productionStartedAt ? { productionStartedAt: now } : {}),
          ...(input.toStatus === 'delivered' ? { deliveredAt: now } : {}),
        };
        const row = await repository.updateOrder(tx.db, order.id, stamps);
        await repository.insertHistory(tx.db, { orderId: order.id, fromStatus: order.status, toStatus: input.toStatus, actorUserId: actor.userId, actorRole: 'admin', reason: input.reason });
        if (input.toStatus === 'out_for_delivery') await repository.saveDelivery(tx.db, order.id, { dispatchedAt: now });
        if (input.toStatus === 'delivered') await repository.saveDelivery(tx.db, order.id, { deliveredAt: now });
        await customer.queueReceipt(tx, order.id);
        const news = NEWS[input.toStatus];
        if (news) {
          await deps.notifications.notify(tx, { userId: order.userId, type: 'order_status', title: news.title, body: news.body(order.ref), linkPath: customer.pathOf(order) });
          if (news.email && person) {
            await deps.notifications.queueEmail(tx, {
              template: 'order_status',
              to: person.email,
              data: { subject: `${news.title}: ${order.ref}`, name: person.name, lines: [news.body(order.ref)], linkUrl: customer.pageOf(order), linkLabel: 'See your order' },
              relatedEntityType: 'order',
              relatedEntityId: order.id,
            });
          }
        }
        await audit.record(
          tx,
          { actorUserId: actor.userId, actorRole: 'admin', action: 'order.status_changed', entityType: 'order', entityId: order.id, before: { status: order.status }, after: { status: input.toStatus }, reason: input.reason ?? undefined },
          actor.context,
        );
        return row;
      });
      return view(done);
    },

    async cancel(idOrRef: string, input: z.output<typeof adminCancelSchema>, actor: Actor): Promise<AdminOrder> {
      const owner = await repository.findOrder(database.db, repository.byIdOrRef(idOrRef));
      const person = owner ? (await identity.people([owner.userId])).get(owner.userId) : undefined;
      const row = await database.withTx(async (tx) => {
        const order = await lock(tx, idOrRef);
        if (FINAL_STATUSES.includes(order.status)) {
          throw new AppError(409, 'CANCELLATION_NOT_ALLOWED', order.status === 'cancelled' ? 'This order was already cancelled.' : 'A delivered order cannot be cancelled.');
        }
        // The admin may cancel at any live status; the reason is recorded (D15).
        await customer.cancelInside(tx, order, { userId: actor.userId, role: 'admin' }, input.reason, actor.context, person);
        return (await repository.findOrder(tx.db, repository.byIdOrRef(order.id)))!;
      });
      return view(row);
    },

    async addNote(idOrRef: string, body: string, actor: Actor): Promise<AdminOrder> {
      const row = await database.withTx(async (tx) => {
        const order = await lock(tx, idOrRef);
        const note = await repository.insertNote(tx.db, { orderId: order.id, authorUserId: actor.userId, body });
        await audit.record(
          tx,
          { actorUserId: actor.userId, actorRole: 'admin', action: 'order.note_added', entityType: 'order', entityId: order.id, after: { noteId: note.id } },
          actor.context,
        );
        return order;
      });
      return view((await repository.findOrder(database.db, repository.byIdOrRef(row.id)))!);
    },

    /** Delivery details, and a new delivery charge for this order, which needs a reason. */
    async updateDelivery(idOrRef: string, input: z.output<typeof deliveryUpdateSchema>, actor: Actor): Promise<AdminOrder> {
      const owner = await repository.findOrder(database.db, repository.byIdOrRef(idOrRef));
      const person = owner ? (await identity.people([owner.userId])).get(owner.userId) : undefined;
      const row = await database.withTx(async (tx) => {
        const order = await lock(tx, idOrRef);
        if (FINAL_STATUSES.includes(order.status)) throw invalid('This order is closed, so its delivery cannot change.');
        const before = await repository.deliveryOf(tx.db, order.id);
        await repository.saveDelivery(tx.db, order.id, {
          method: input.method,
          expectedOn: input.expectedOn,
          carrierName: input.carrierName,
          trackingRef: input.trackingRef,
          trackingUrl: input.trackingUrl,
          deliveryNote: input.deliveryNote,
        });
        let updated = order;
        // A charge still to be quoted is set even when it is zero.
        const pending = isDeliveryPending(order);
        if (input.deliveryChargePaise !== null && (pending || input.deliveryChargePaise !== order.deliveryChargePaise)) {
          updated = await repository.updateOrder(tx.db, order.id, {
            deliveryChargePaise: input.deliveryChargePaise,
            deliveryOverridePaise: input.deliveryChargePaise,
            totalPaise: order.subtotalPaise - order.discountPaise + input.deliveryChargePaise + order.taxPaise,
          });
          await customer.queueReceipt(tx, order.id);
          // The status follows the new total.
          updated = await repository.updateOrder(tx.db, order.id, { paymentStatus: paymentStatusOf(updated.totalPaise, updated.paidPaise, updated.refundedPaise) });
          await audit.record(
            tx,
            {
              actorUserId: actor.userId,
              actorRole: 'admin',
              action: 'order.delivery_charge_changed',
              entityType: 'order',
              entityId: order.id,
              before: { deliveryChargePaise: order.deliveryChargePaise, totalPaise: order.totalPaise },
              after: { deliveryChargePaise: input.deliveryChargePaise, totalPaise: updated.totalPaise },
              reason: input.reason ?? undefined,
            },
            actor.context,
          );
          const rupees = (paise: number) => `Rs. ${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
          const title = pending ? 'Delivery charge added' : 'Delivery charge changed';
          const due = Math.max(updated.totalPaise - updated.paidPaise, 0);
          const body = `The delivery charge for order ${order.ref} is ${rupees(input.deliveryChargePaise)}. The total is now ${rupees(updated.totalPaise)}${due > 0 ? `, with ${rupees(due)} to pay` : ''}.`;
          await deps.notifications.notify(tx, { userId: order.userId, type: 'order_status', title, body, linkPath: customer.pathOf(order) });
          if (person) {
            await deps.notifications.queueEmail(tx, {
              template: 'order_status',
              to: person.email,
              data: { subject: `${title}: ${order.ref}`, name: person.name, lines: [body], linkUrl: customer.pageOf(order), linkLabel: 'See your order' },
              relatedEntityType: 'order',
              relatedEntityId: order.id,
            });
          }
        }
        await audit.record(
          tx,
          {
            actorUserId: actor.userId,
            actorRole: 'admin',
            action: 'order.delivery_updated',
            entityType: 'order',
            entityId: order.id,
            before: before ? { method: before.method, expectedOn: before.expectedOn, carrierName: before.carrierName, trackingRef: before.trackingRef } : {},
            after: { method: input.method, expectedOn: input.expectedOn, carrierName: input.carrierName, trackingRef: input.trackingRef },
          },
          actor.context,
        );
        return updated;
      });
      return view(row);
    },
  };
}

export type { OrderStatus };
