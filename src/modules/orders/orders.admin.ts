/** What the admin does with orders: search, status moves, delivery details, notes and cancellation. */
import type { AdminOrder, AdminOrderListItem } from '@nat/contracts/orders';
import { confirmationBlock, FINAL_STATUSES, ORDER_TRANSITIONS } from '@nat/contracts/orders';
import type { adminCancelSchema, adminOrderQuerySchema, deliveryUpdateSchema, statusChangeSchema } from '@nat/contracts/orders';
import type { OrderStatus } from '@nat/contracts/enums';
import type { manualOrderSchema } from '@nat/contracts/orders';
import { routes } from '@nat/contracts/routes';
import { createHash } from 'node:crypto';
import { paymentStatusOf } from '@nat/contracts/payments';
import type { z } from 'zod';
import type { RequestContext } from '../../core/audit/audit';
import type { Tx } from '../../core/db/database';
import { AppError, invalid, notFound } from '../../core/errors/app-error';
import * as idempotency from '../../core/idempotency/idempotency';
import { StockShortage } from '../../core/ports/inventory.port';
import * as repository from './orders.repository';
import { isDeliveryPending, toAdminOrder, toListItem, type PricingSnapshot, type StoredAddress } from './orders.mapper';
import type { OrdersDeps, OrdersService } from './orders.service';

const CREATE_ROUTE = 'POST /admin/orders';
const KEY_PATTERN = /^[A-Za-z0-9_-]{8,100}$/;
/** The largest total the order tables hold. */
const MAX_TOTAL_PAISE = 2_000_000_000;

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
      customer: { id: row.userId, name: person?.name ?? 'Unknown customer', email: person?.email ?? null, phoneE164: person?.mobileE164 ?? null },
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
    /**
     * An order for a sale made outside the website (WhatsApp and the like). The prices are what the admin
     * agreed; stock, history, money and the audit trail follow the same rules as a website order.
     */
    async create(input: z.output<typeof manualOrderSchema>, key: string | undefined, actor: Actor): Promise<AdminOrder> {
      if (!key || !KEY_PATTERN.test(key)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'The Idempotency-Key header is missing or not valid.', [{ field: 'Idempotency-Key', issue: 'required' }]);
      }
      const claim = { userId: actor.userId, route: CREATE_ROUTE, key, requestHash: createHash('sha256').update(JSON.stringify(input)).digest('hex') };
      const variants = await catalog.variants(input.items.flatMap((item) => ('variantId' in item ? [item.variantId] : [])));
      const lines = input.items.map((item, index) => {
        const money = { unitPricePaise: item.unitPricePaise, quantity: item.quantity, lineTotalPaise: item.unitPricePaise * item.quantity };
        if (!('variantId' in item)) return { ...money, productId: null, variantId: null, nameSnapshot: item.name, variantSnapshot: null, stocked: false };
        const variant = variants.find((found) => found.variantId === item.variantId);
        if (!variant) throw invalid('One of the products was not found.', [{ field: `items.${index}.variantId`, issue: 'That product was not found.' }]);
        return { ...money, productId: variant.productId, variantId: variant.variantId, nameSnapshot: variant.name, variantSnapshot: variant.variantLabel, stocked: variant.fulfilmentType === 'ready_made' };
      });
      const subtotalPaise = lines.reduce((sum, line) => sum + line.lineTotalPaise, 0);
      const charge = input.deliveryChargePaise;
      const totalPaise = subtotalPaise + (charge ?? 0);
      if (totalPaise > MAX_TOTAL_PAISE) throw invalid('That order total is too large.');
      const { label: _label, isDefault: _isDefault, phone, line2, landmark, ...rest } = input.address;
      const stored: StoredAddress = { ...rest, phoneE164: phone, line2: line2 || null, landmark: landmark || null };

      const orderId = await database.withTx(async (tx) => {
        const claimed = await idempotency.claim(tx.db, claim);
        if (claimed.state === 'mismatch') throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'This request key was already used for a different order.');
        if (claimed.state === 'replay') return (claimed.body as { orderId: string }).orderId;

        const buyer = await identity.buyer(tx, input.customer, stored, actor);
        const order = await repository.insertOrder(tx.db, {
          userId: buyer.id,
          source: input.source,
          addressSnapshot: stored,
          subtotalPaise,
          discountPaise: 0,
          deliveryChargePaise: charge ?? 0,
          deliveryOverridePaise: charge,
          taxPaise: 0,
          totalPaise,
          paymentStatus: paymentStatusOf(totalPaise, 0, 0),
          pricingSnapshot: {
            breakdown: { subtotalPaise, discountPaise: 0, deliveryChargePaise: charge ?? 0, taxPaise: 0, totalPaise, appliedPromotions: [], deliveryRule: charge === null ? 'to_be_quoted' : 'admin_override' },
            couponCode: null,
            customerNote: null,
          } satisfies PricingSnapshot,
          placedAt: new Date(),
        });
        const items = await repository.insertItems(tx.db, lines.map(({ stocked: _stocked, ...line }) => ({ ...line, orderId: order.id, customisation: null })));
        await repository.insertHistory(tx.db, { orderId: order.id, fromStatus: null, toStatus: 'placed', actorUserId: actor.userId, actorRole: 'admin' });

        const stocked = items.filter((_item, index) => lines[index]!.stocked);
        try {
          await deps.inventory.take(
            tx,
            stocked.flatMap((item) => (item.variantId ? [{ variantId: item.variantId, quantity: item.quantity, orderItemId: item.id }] : [])),
            actor.userId,
          );
        } catch (error) {
          if (!(error instanceof StockShortage)) throw error;
          const name = lines.find((line) => line.variantId === error.variantId)?.nameSnapshot ?? 'This piece';
          throw new AppError(409, 'OUT_OF_STOCK', error.available > 0 ? `Only ${error.available} left of ${name}.` : `${name} is sold out.`);
        }
        if (input.note) await repository.insertNote(tx.db, { orderId: order.id, authorUserId: actor.userId, body: input.note });
        if (input.payment) await deps.payments().recordForNewOrder(tx, { orderId: order.id, ...input.payment, actorUserId: actor.userId, context: actor.context });
        await customer.queueReceipt(tx, order.id);
        await deps.notifications.notify(tx, { userId: buyer.id, type: 'order_status', title: 'Order added', body: `We have added order ${order.ref} to your account.`, linkPath: customer.pathOf(order) });
        if (input.emailCustomer && buyer.email) {
          const rupees = (paise: number) => `Rs. ${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
          await deps.notifications.queueEmail(tx, {
            template: 'order_status',
            to: buyer.email,
            data: {
              subject: `Your order ${order.ref}`,
              name: buyer.name,
              lines: [
                `We have recorded your order ${order.ref}.`,
                ...items.map((item) => `${item.quantity} x ${item.nameSnapshot}: ${rupees(item.lineTotalPaise)}`),
                charge === null ? `Total ${rupees(totalPaise)}, before the delivery charge.` : `Total ${rupees(totalPaise)}, including delivery.`,
                ...(input.payment ? [`Received ${rupees(input.payment.amountPaise)}.`] : []),
                ...(buyer.canSignIn ? [] : ['To see your order on our website, use "Forgot password" with this email address and set a password.']),
              ],
              linkUrl: buyer.canSignIn ? customer.pageOf(order) : new URL(routes.auth.forgotPassword(), deps.appBaseUrl).toString(),
              linkLabel: buyer.canSignIn ? 'See your order' : 'Set a password',
            },
            relatedEntityType: 'order',
            relatedEntityId: order.id,
          });
        }
        await audit.record(
          tx,
          { actorUserId: actor.userId, actorRole: 'admin', action: 'order.added_by_admin', entityType: 'order', entityId: order.id, after: { ref: order.ref, source: input.source, totalPaise, items: items.length } },
          actor.context,
        );
        await idempotency.finish(tx.db, { userId: actor.userId, route: CREATE_ROUTE, key, status: 201, body: { orderId: order.id } });
        return order.id;
      });
      return view((await repository.findOrder(database.db, repository.byIdOrRef(orderId)))!);
    },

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
            customer: { id: row.userId, name: person?.name ?? 'Unknown customer', email: person?.email ?? null, phoneE164: person?.mobileE164 ?? null },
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
          if (news.email && person?.email) {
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
          if (person?.email) {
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
