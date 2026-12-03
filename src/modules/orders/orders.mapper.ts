/** Database rows to the shapes that cross the API. Customers never get internal notes or admin reasons. */
import { HOME_COUNTRY } from '@nat/contracts/countries';
import type { Address, Order, OrderItem, PriceBreakdown } from '@nat/contracts/entities';
import { CUSTOMER_CANCEL_STATUSES, type AdminOrder, type AdminOrderListItem, type DeliveryDetails, type OrderDetail, type OrderSummary } from '@nat/contracts/orders';
import type { DeliveryRow, HistoryRow, ItemRow, NoteRow, OrderRow } from './orders.repository';

export type StoredAddress = Omit<Address, 'id' | 'isDefault' | 'label'>;

export interface PricingSnapshot {
  breakdown: PriceBreakdown;
  couponCode: string | null;
  customerNote: string | null;
}

const snapshotOf = (row: OrderRow) => row.pricingSnapshot as PricingSnapshot;

/** Waiting for the shop to add the delivery charge. */
export const isDeliveryPending = (row: OrderRow) => snapshotOf(row).breakdown.deliveryRule === 'to_be_quoted' && row.deliveryOverridePaise === null;

/** Orders placed before other countries could order were all in India. */
export const addressOf = (row: OrderRow): StoredAddress => ({ ...(row.addressSnapshot as StoredAddress), countryCode: (row.addressSnapshot as Partial<StoredAddress>).countryCode ?? HOME_COUNTRY });

export const toItem = (row: ItemRow): OrderItem => ({
  id: row.id,
  productId: row.productId,
  variantId: row.variantId,
  nameSnapshot: row.nameSnapshot,
  variantSnapshot: row.variantSnapshot,
  unitPricePaise: row.unitPricePaise,
  quantity: row.quantity,
  lineTotalPaise: row.lineTotalPaise,
  customisation: (row.customisation as Record<string, string> | null) ?? null,
});

export function toOrder(row: OrderRow, items: ItemRow[]): Order {
  const snapshot = snapshotOf(row);
  return {
    id: row.id,
    ref: row.ref,
    type: row.type,
    userId: row.userId,
    status: row.status,
    paymentStatus: row.paymentStatus,
    items: items.map(toItem),
    shippingAddress: addressOf(row),
    deliveryPending: isDeliveryPending(row),
    // What was charged, as it stood when the order was placed, with any later delivery change applied.
    pricing: {
      ...snapshot.breakdown,
      subtotalPaise: row.subtotalPaise,
      discountPaise: row.discountPaise,
      deliveryChargePaise: row.deliveryChargePaise,
      taxPaise: row.taxPaise,
      totalPaise: row.totalPaise,
      deliveryRule: row.deliveryOverridePaise !== null ? 'admin_override' : snapshot.breakdown.deliveryRule,
    },
    paidPaise: row.paidPaise,
    // A cancelled order owes nothing.
    balancePaise: row.status === 'cancelled' ? 0 : Math.max(row.totalPaise - row.paidPaise, 0),
    refundedPaise: row.refundedPaise,
    customOrderId: row.customRequestId,
    quotationVersionId: row.quotationVersionId,
    placedAt: row.placedAt.toISOString(),
    productionStartedAt: row.productionStartedAt?.toISOString() ?? null,
    deliveredAt: row.deliveredAt?.toISOString() ?? null,
    cancelledAt: row.cancelledAt?.toISOString() ?? null,
    cancelReason: row.cancelReason,
    canCustomerCancel: row.type === 'regular' && CUSTOMER_CANCEL_STATUSES.includes(row.status),
  };
}

export const toDelivery = (row: DeliveryRow | null): DeliveryDetails | null =>
  row
    ? {
        method: row.method,
        carrierName: row.carrierName,
        trackingRef: row.trackingRef,
        trackingUrl: row.trackingUrl,
        expectedOn: row.expectedOn,
        deliveryNote: row.deliveryNote,
      }
    : null;

export function toOrderDetail(row: OrderRow, items: ItemRow[], history: HistoryRow[], delivery: DeliveryRow | null, paymentInstructions: string | null): OrderDetail {
  const order = toOrder(row, items);
  return {
  ...order,
  paymentInstructions: order.balancePaise > 0 && !order.deliveryPending ? paymentInstructions : null,
  history: history.map((event) => ({ status: event.toStatus, at: event.createdAt.toISOString() })),
  delivery: toDelivery(delivery),
  };
}

export const toSummary = (row: OrderRow, items: ItemRow[]): OrderSummary => ({
  id: row.id,
  ref: row.ref,
  status: row.status,
  totalPaise: row.totalPaise,
  itemCount: items.reduce((sum, item) => sum + item.quantity, 0),
  firstItemName: items[0]?.nameSnapshot ?? '',
  placedAt: row.placedAt.toISOString(),
});

export const toListItem = (row: OrderRow, items: ItemRow[], customerName: string): AdminOrderListItem => ({
  id: row.id,
  ref: row.ref,
  type: row.type,
  source: row.source,
  status: row.status,
  paymentStatus: row.paymentStatus,
  customerName,
  totalPaise: row.totalPaise,
  itemCount: items.reduce((sum, item) => sum + item.quantity, 0),
  placedAt: row.placedAt.toISOString(),
});

export function toAdminOrder(
  row: OrderRow,
  parts: {
    items: ItemRow[];
    history: HistoryRow[];
    notes: NoteRow[];
    delivery: DeliveryRow | null;
    customer: AdminOrder['customer'];
    allReadyMade: boolean;
  },
): AdminOrder {
  const snapshot = snapshotOf(row);
  const delivery = toDelivery(parts.delivery);
  return {
    ...toOrder(row, parts.items),
    source: row.source,
    customer: parts.customer,
    history: parts.history.map((event) => ({
      id: event.id,
      at: event.createdAt.toISOString(),
      from: event.fromStatus,
      to: event.toStatus,
      note: event.reason,
      by: event.actorRole,
    })),
    notes: parts.notes.map((note) => ({ id: note.id, at: note.createdAt.toISOString(), body: note.body })),
    delivery: delivery ?? { method: 'own', carrierName: null, trackingRef: null, trackingUrl: null, expectedOn: null, deliveryNote: null },
    allReadyMade: parts.allReadyMade,
    customerNote: snapshot.customerNote,
    appliedPromotions: snapshot.breakdown.appliedPromotions,
    couponCode: snapshot.couponCode,
    deliveryRule: row.deliveryOverridePaise !== null ? 'admin_override' : snapshot.breakdown.deliveryRule,
  };
}
