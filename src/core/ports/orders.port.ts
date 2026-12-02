import type { Address } from '@nat/contracts/entities';
import type { OrderStatus } from '@nat/contracts/enums';
import type { OrderDetail } from '@nat/contracts/orders';
import type { Tx } from '../db/database';

/** What an accepted quotation turns into (D5, D8, D23). */
export interface QuotationOrder {
  userId: string;
  /** The request's own number: the customer follows one number from start to end. */
  ref: string;
  requestId: string;
  quotationId: string;
  itemName: string;
  itemDetail: string | null;
  amountPaise: number;
  discountPaise: number;
  address: Omit<Address, 'id' | 'isDefault' | 'label'>;
}

/** What the money record needs to know about an order. */
export interface OrderAccount {
  id: string;
  ref: string;
  userId: string;
  type: 'regular' | 'custom';
  status: OrderStatus;
  totalPaise: number;
  paidPaise: number;
}

export interface DeliveredOrder {
  id: string;
  ref: string;
  type: 'regular' | 'custom';
  deliveredAt: string | null;
  items: { productId: string | null; name: string }[];
}

export interface OrdersPort {
  /** A customer's delivered orders, newest first. Only these can be reviewed (D12). */
  deliveredFor(userId: string): Promise<DeliveredOrder[]>;
  /** The number and first item of some orders. */
  summaries(ids: string[]): Promise<Map<string, { ref: string; itemName: string }>>;
  /** Holds the order until the transaction ends, so two money changes cannot cross. Null when unknown. */
  lockAccount(tx: Tx, idOrRef: string): Promise<OrderAccount | null>;
  account(idOrRef: string): Promise<OrderAccount | null>;
  /** The figures worked out from the money records, kept on the order. */
  saveTotals(tx: Tx, orderId: string, totals: { paidPaise: number; refundedPaise: number }): Promise<void>;
  /** Order ids by number, and numbers by order id or order line id. Unknown ones are left out. */
  refsById(ids: string[]): Promise<Map<string, string>>;
  refsByItem(itemIds: string[]): Promise<Map<string, string>>;
  /** Orders a customer has placed and not cancelled. Inside a transaction, pass it, so no second connection is used. */
  countOrders(userId: string, tx?: Tx): Promise<number>;
  /** Pieces inside orders that are placed but not yet delivered, by variant. */
  openQuantities(variantIds: string[]): Promise<Map<string, number>>;
  /** Open orders by product. */
  openOrderCounts(productIds: string[]): Promise<Map<string, number>>;
  /** Makes the custom order of an accepted quotation, inside the caller's transaction. */
  createFromQuotation(tx: Tx, input: QuotationOrder): Promise<{ id: string; ref: string; totalPaise: number }>;
  /** The custom order made from a request, as its customer sees it. */
  customDetail(requestId: string): Promise<OrderDetail | null>;
  /** The status of each request's order. Requests without an order are absent. */
  customStatuses(requestIds: string[]): Promise<Map<string, { id: string; ref: string; status: OrderStatus }>>;
}
