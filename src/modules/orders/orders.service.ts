/** Checkout and Cash on Delivery orders, as the customer sees them. */
import { createHash } from 'node:crypto';
import type { CartLine } from '@nat/contracts/cart';
import type { Address, AppliedPromotion } from '@nat/contracts/entities';
import { CUSTOMER_CANCEL_STATUSES, type CheckoutQuote, type OrderDetail, type OrderSummary } from '@nat/contracts/orders';
import { routes } from '@nat/contracts/routes';
import type { z } from 'zod';
import type { placeOrderSchema, quoteRequestSchema } from '@nat/contracts/orders';
import type { Audit, RequestContext } from '../../core/audit/audit';
import { lineOf } from '../../core/cart-line';
import type { Sealer } from '../../core/crypto/crypto';
import type { Database, Tx } from '../../core/db/database';
import { AppError, notFound } from '../../core/errors/app-error';
import * as idempotency from '../../core/idempotency/idempotency';
import type { CartPort, CartRow } from '../../core/ports/cart.port';
import type { CatalogPort, PurchasableVariant } from '../../core/ports/catalog.port';
import type { IdentityPort, PersonSummary } from '../../core/ports/identity.port';
import { StockShortage, type InventoryPort } from '../../core/ports/inventory.port';
import type { NotificationsPort } from '../../core/ports/notifications.port';
import type { PricingPort, PriceQuote } from '../../core/ports/pricing.port';
import type { Queue } from '../../core/queue/queue';
import * as repository from './orders.repository';
import { toOrderDetail, toSummary, type PricingSnapshot, type StoredAddress } from './orders.mapper';

export const QUOTE_SECONDS = 15 * 60;
const PLACE_ROUTE = 'POST /orders';
const KEY_PATTERN = /^[A-Za-z0-9_-]{8,100}$/;

export interface OrdersDeps {
  database: Database;
  audit: Audit;
  catalog: CatalogPort;
  inventory: InventoryPort;
  pricing: PricingPort;
  cart: CartPort;
  identity: Pick<IdentityPort, 'people' | 'searchPeople' | 'address'>;
  notifications: NotificationsPort;
  queue: Queue;
  quoteSealer: Sealer;
  appBaseUrl: string;
  adminBaseUrl: string;
  adminNotifyEmail?: string;
}

interface QuoteToken {
  userId: string;
  totalPaise: number;
}

interface Gathered {
  rows: CartRow[];
  lines: CartLine[];
  variants: PurchasableVariant[];
  address: Address;
  person: PersonSummary | undefined;
}

interface Assembled {
  lines: CartLine[];
  variants: PurchasableVariant[];
  address: Address;
  mobile: string | null;
  quote: PriceQuote;
  problems: string[];
  /** Which problem needs which error when an order is placed. */
  fatal: AppError | null;
}

const oneLine = (address: StoredAddress) =>
  [address.line1, address.line2, address.landmark, address.city, address.pinCode].filter(Boolean).join(', ');

export const priceChanged = () =>
  new AppError(409, 'PRICE_CHANGED', 'The prices or delivery charge changed. Please check your order again.');

export type OrdersService = ReturnType<typeof createOrdersService>;

export function createOrdersService(deps: OrdersDeps) {
  const { database, audit, catalog, inventory, pricing, cart, identity, notifications } = deps;

  /** Everything read from the database before any order work starts, so a transaction never waits for a second connection. */
  async function gather(userId: string, addressId: string): Promise<Gathered> {
    const [address, rows, people] = await Promise.all([identity.address(userId, addressId), cart.items(userId), identity.people([userId])]);
    if (!address) throw notFound('That address was not found.');
    const variants = await catalog.variants(rows.map((row) => row.variantId));
    const lines = rows.flatMap((row) => {
      const line = lineOf(row, variants.find((variant) => variant.variantId === row.variantId));
      return line ? [line] : [];
    });
    return { rows, lines, variants, address, person: people.get(userId) };
  }

  /** The price and what stands in the way. Inside a transaction, it uses that transaction only. */
  async function assemble(userId: string, found: Gathered, couponCode: string | null, tx?: Tx): Promise<Assembled> {
    const { lines, variants, address } = found;
    const mobile = found.person?.mobileE164 ?? null;
    const quote = await pricing.price(
      {
        userId,
        pinCode: address.pinCode,
        couponCode,
        lines: lines.map((line) => {
          const variant = variants.find((item) => item.variantId === line.variantId)!;
          return { unitPricePaise: line.unitPricePaise, quantity: line.quantity, collectionId: variant.collectionId, freeDelivery: variant.freeDelivery };
        }),
      },
      tx,
    );

    const problems: string[] = [];
    let fatal: AppError | null = null;
    const fail = (error: AppError) => {
      problems.push(error.message);
      fatal ??= error;
    };
    if (lines.length === 0) fail(new AppError(409, 'CONFLICT', 'Your cart is empty.'));
    for (const line of lines) {
      if (line.issue === 'unavailable') fail(new AppError(409, 'CONFLICT', `${line.name} is no longer available.`));
      else if (line.issue === 'out_of_stock') fail(new AppError(409, 'OUT_OF_STOCK', `${line.name} is sold out.`));
      else if (line.issue === 'not_enough_stock') {
        fail(new AppError(409, 'OUT_OF_STOCK', `Only ${line.availableQuantity} left of ${line.name}.`, [{ field: `variants.${line.variantId}`, issue: `max_available_${line.availableQuantity}` }]));
      }
    }
    if (!quote.serviceable) fail(new AppError(422, 'AREA_NOT_SERVICEABLE', quote.notServiceableMessage ?? 'We do not deliver to this PIN code yet.'));
    if (!mobile) fail(new AppError(422, 'MOBILE_REQUIRED', 'Add your mobile number in your account before ordering.'));
    if (quote.coupon && !quote.coupon.valid) fail(new AppError(422, 'COUPON_INVALID', quote.coupon.message ?? 'That code is not valid.'));
    return { lines, variants, address, mobile, quote, problems, fatal };
  }

  async function quote(userId: string, input: z.output<typeof quoteRequestSchema>): Promise<CheckoutQuote> {
    const found = await assemble(userId, await gather(userId, input.addressId), input.couponCode);
    const canPlace = found.problems.length === 0;
    return {
      lines: found.lines,
      pricing: found.quote.breakdown,
      serviceable: found.quote.serviceable,
      notServiceableMessage: found.quote.notServiceableMessage,
      coupon: found.quote.coupon,
      mobileRequired: found.mobile === null,
      problems: found.problems,
      canPlace,
      quoteToken: canPlace ? deps.quoteSealer.seal({ userId, totalPaise: found.quote.breakdown.totalPaise } satisfies QuoteToken, QUOTE_SECONDS) : null,
    };
  }

  async function detail(row: repository.OrderRow, db = database.db): Promise<OrderDetail> {
    // One after another: inside a transaction there is a single connection.
    const items = await repository.itemsOf(db, [row.id]);
    const history = await repository.historyOf(db, row.id);
    const delivery = await repository.deliveryOf(db, row.id);
    return toOrderDetail(row, items, history, delivery);
  }

  /** Puts a cancelled order's pieces and offers back. Shared by the customer's and the admin's cancel. */
  async function cancelInside(
    tx: Tx,
    order: repository.OrderRow,
    by: { userId: string; role: 'customer' | 'admin' },
    reason: string | null,
    context: RequestContext,
    person: PersonSummary | undefined,
  ) {
    const items = await repository.itemsOf(tx.db, [order.id]);
    await repository.updateOrder(tx.db, order.id, { status: 'cancelled', cancelledAt: new Date(), cancelReason: reason, cancelledBy: by.userId });
    await repository.insertHistory(tx.db, { orderId: order.id, fromStatus: order.status, toStatus: 'cancelled', actorUserId: by.userId, actorRole: by.role, reason });
    await inventory.restore(
      tx,
      items.flatMap((item) => (item.variantId ? [{ variantId: item.variantId, quantity: item.quantity, orderItemId: item.id }] : [])),
      by.userId,
    );
    await pricing.release(tx, order.id);
    await audit.record(
      tx,
      {
        actorUserId: by.userId,
        actorRole: by.role,
        action: 'order.cancelled',
        entityType: 'order',
        entityId: order.id,
        before: { status: order.status },
        after: { status: 'cancelled' },
        reason: reason ?? undefined,
      },
      context,
    );
    if (person) {
      await notifications.queueEmail(tx, {
        template: 'order_cancelled',
        to: person.email,
        data: { name: person.name, ref: order.ref, reason, orderUrl: new URL(routes.orders.detail(order.ref), deps.appBaseUrl).toString() },
        relatedEntityType: 'order',
        relatedEntityId: order.id,
      });
    }
  }

  return {
    quote,
    cancelInside,
    detail,

    async place(
      userId: string,
      input: z.output<typeof placeOrderSchema>,
      idempotencyKey: string | undefined,
      context: RequestContext,
    ): Promise<{ status: number; body: OrderDetail }> {
      if (!idempotencyKey || !KEY_PATTERN.test(idempotencyKey)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'The Idempotency-Key header is missing or not valid.', [{ field: 'Idempotency-Key', issue: 'required' }]);
      }
      const requestHash = createHash('sha256')
        .update(JSON.stringify([input.addressId, input.couponCode, input.quoteToken, input.note]))
        .digest('hex');

      const claimInput = { userId, route: PLACE_ROUTE, key: idempotencyKey, requestHash };
      // A request answered before is answered again, without any work.
      const earlier = await idempotency.peek(database.db, claimInput);
      if (earlier.state === 'mismatch') throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'This request key was already used for a different order.');
      if (earlier.state === 'replay') return { status: earlier.status, body: earlier.body as OrderDetail };
      const gathered = await gather(userId, input.addressId);

      return database.withTx(async (tx) => {
        const claim = await idempotency.claim(tx.db, claimInput);
        if (claim.state === 'mismatch') {
          throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'This request key was already used for a different order.');
        }
        if (claim.state === 'replay') return { status: claim.status, body: claim.body as OrderDetail };

        const found = await assemble(userId, gathered, input.couponCode, tx);
        if (found.fatal) throw found.fatal;
        // The customer confirms what they saw: if the total moved since, they must look again.
        const token = deps.quoteSealer.open<QuoteToken>(input.quoteToken);
        if (!token || token.userId !== userId || token.totalPaise !== found.quote.breakdown.totalPaise) throw priceChanged();

        const { breakdown } = found.quote;
        const placedAt = new Date();
        const stored: StoredAddress = {
          recipientName: found.address.recipientName,
          phoneE164: found.address.phoneE164,
          line1: found.address.line1,
          line2: found.address.line2,
          landmark: found.address.landmark,
          city: found.address.city,
          state: found.address.state,
          pinCode: found.address.pinCode,
        };
        const order = await repository.insertOrder(tx.db, {
          userId,
          addressSnapshot: stored,
          subtotalPaise: breakdown.subtotalPaise,
          discountPaise: breakdown.discountPaise,
          deliveryChargePaise: breakdown.deliveryChargePaise,
          taxPaise: 0,
          totalPaise: breakdown.totalPaise,
          pricingSnapshot: {
            breakdown,
            couponCode: found.quote.coupon?.valid ? found.quote.coupon.code : null,
            customerNote: input.note,
          } satisfies PricingSnapshot,
          placedAt,
        });
        const items = await repository.insertItems(
          tx.db,
          found.lines.map((line) => ({
            orderId: order.id,
            productId: line.productId,
            variantId: line.variantId,
            nameSnapshot: line.name,
            variantSnapshot: line.variantLabel,
            unitPricePaise: line.unitPricePaise,
            quantity: line.quantity,
            lineTotalPaise: line.lineTotalPaise,
            customisation: line.customisation,
          })),
        );
        await repository.insertHistory(tx.db, { orderId: order.id, fromStatus: null, toStatus: 'placed', actorUserId: userId, actorRole: 'customer' });

        // Pieces that keep stock are taken off now; if one is gone the whole order is undone.
        const stocked = items.filter((item) => found.variants.find((variant) => variant.variantId === item.variantId)?.fulfilmentType === 'ready_made');
        try {
          await inventory.take(
            tx,
            stocked.flatMap((item) => (item.variantId ? [{ variantId: item.variantId, quantity: item.quantity, orderItemId: item.id }] : [])),
            userId,
          );
        } catch (error) {
          if (!(error instanceof StockShortage)) throw error;
          const name = found.lines.find((line) => line.variantId === error.variantId)?.name ?? 'This piece';
          throw new AppError(
            409,
            'OUT_OF_STOCK',
            error.available > 0 ? `Only ${error.available} left of ${name}.` : `${name} is sold out.`,
            [{ field: `variants.${error.variantId}`, issue: `max_available_${error.available}` }],
          );
        }

        await pricing.redeem(tx, { orderId: order.id, userId, applied: breakdown.appliedPromotions as AppliedPromotion[] });
        await cart.clear(tx, userId, gathered.rows.map((row) => row.lineId));
        await audit.record(
          tx,
          {
            actorUserId: userId,
            actorRole: 'customer',
            action: 'order.placed',
            entityType: 'order',
            entityId: order.id,
            after: { ref: order.ref, totalPaise: order.totalPaise, items: items.length, paymentMethod: 'cod' },
          },
          context,
        );

        const person = gathered.person;
        const emailData = {
          ref: order.ref,
          totalPaise: order.totalPaise,
          items: items.map((item) => ({ name: item.nameSnapshot, quantity: item.quantity, lineTotalPaise: item.lineTotalPaise })),
          deliverTo: `${stored.recipientName}, ${oneLine(stored)}`,
        };
        if (person) {
          await notifications.queueEmail(tx, {
            template: 'order_placed',
            to: person.email,
            data: { ...emailData, name: person.name, orderUrl: new URL(routes.orders.detail(order.ref), deps.appBaseUrl).toString() },
            relatedEntityType: 'order',
            relatedEntityId: order.id,
          });
        }
        if (deps.adminNotifyEmail) {
          await notifications.queueEmail(tx, {
            template: 'order_received_admin',
            to: deps.adminNotifyEmail,
            data: { ...emailData, customerName: person?.name ?? 'A customer', orderUrl: new URL(`/orders/${order.ref}`, deps.adminBaseUrl).toString() },
            relatedEntityType: 'order',
            relatedEntityId: order.id,
          });
        }

        const body = toOrderDetail(order, items, await repository.historyOf(tx.db, order.id), null);
        await idempotency.finish(tx.db, { userId, route: PLACE_ROUTE, key: idempotencyKey, status: 201, body });
        return { status: 201, body };
      });
    },

    /** The customer's orders, each complete, from a few queries (for the order list and the home page). */
    async listDetails(userId: string, page: number, pageSize: number): Promise<{ items: OrderDetail[]; total: number }> {
      const { rows, total } = await repository.listForUser(database.db, userId, page, pageSize);
      const ids = rows.map((row) => row.id);
      const items = await repository.itemsOf(database.db, ids);
      const history = await repository.historiesOf(database.db, ids);
      const deliveries = await repository.deliveriesOf(database.db, ids);
      return {
        total,
        items: rows.map((row) =>
          toOrderDetail(
            row,
            items.filter((item) => item.orderId === row.id),
            history.filter((item) => item.orderId === row.id),
            deliveries.find((item) => item.orderId === row.id) ?? null,
          ),
        ),
      };
    },

    async list(userId: string, page: number, pageSize: number): Promise<{ items: OrderSummary[]; total: number }> {
      const { rows, total } = await repository.listForUser(database.db, userId, page, pageSize);
      const items = await repository.itemsOf(database.db, rows.map((row) => row.id));
      return { items: rows.map((row) => toSummary(row, items.filter((item) => item.orderId === row.id))), total };
    },

    /** Another customer's order answers "not found", like one that does not exist. */
    async get(userId: string, ref: string): Promise<OrderDetail> {
      const row = await repository.findOrder(database.db, repository.ownedByRef(userId, ref));
      if (!row) throw notFound('That order was not found.');
      return detail(row);
    },

    async cancel(userId: string, ref: string, reason: string | null, context: RequestContext): Promise<OrderDetail> {
      const person = (await identity.people([userId])).get(userId);
      return database.withTx(async (tx) => {
        const order = await repository.lockOrder(tx.db, repository.ownedByRef(userId, ref));
        if (!order) throw notFound('That order was not found.');
        // Checked on the server, after the order is held: a status move cannot slip in between.
        if (order.status === 'cancelled') throw new AppError(409, 'CANCELLATION_NOT_ALLOWED', 'This order was already cancelled.');
        if (!CUSTOMER_CANCEL_STATUSES.includes(order.status)) {
          throw new AppError(409, 'CANCELLATION_NOT_ALLOWED', 'This order can no longer be cancelled here because we have started on it. Please contact us.');
        }
        await cancelInside(tx, order, { userId, role: 'customer' }, reason, context, person);
        return detail((await repository.findOrder(tx.db, repository.byIdOrRef(order.id)))!, tx.db);
      });
    },

    port: {
      countOrders: (userId: string, tx?: Tx) => repository.countLive(tx?.db ?? database.db, userId),
      async openQuantities(variantIds: string[]) {
        return new Map((await repository.openQuantities(database.db, variantIds)).flatMap((row) => (row.variantId ? [[row.variantId, row.total] as const] : [])));
      },
      async openOrderCounts(productIds: string[]) {
        return new Map((await repository.openOrderCounts(database.db, productIds)).flatMap((row) => (row.productId ? [[row.productId, row.total] as const] : [])));
      },
    },
  };
}

