import type { MadeToOrderRow, StockMove, StockMoveKind, StockOverview, StockRow } from '@nat/contracts/inventory';
import type { z } from 'zod';
import type { stockAdjustSchema } from '@nat/contracts/inventory';
import type { Audit, RequestContext } from '../../core/audit/audit';
import type { Database } from '../../core/db/database';
import { conflict, notFound } from '../../core/errors/app-error';
import type { CatalogPort } from '../../core/ports/catalog.port';
import type { OrdersPort } from '../../core/ports/orders.port';
import * as repository from './inventory.repository';

export interface Actor {
  userId: string;
  context: RequestContext;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KIND: Record<repository.MovementRow['reason'], StockMoveKind> = {
  order_placed: 'order',
  order_cancelled: 'cancelled_order',
  manual_adjust: 'correction',
  restock: 'received',
  return: 'received',
  damaged: 'damaged',
};
const REASON_OF = { received: 'restock', correction: 'manual_adjust', damaged: 'damaged' } as const;
const DEFAULT_NOTE: Record<StockMoveKind, string> = {
  received: 'Stock received',
  correction: 'Count correction',
  damaged: 'Damaged or lost',
  order: 'Taken for an order',
  cancelled_order: 'Returned from a cancelled order',
};

interface Links {
  catalog: () => CatalogPort;
  orders: () => Pick<OrdersPort, 'openQuantities' | 'openOrderCounts' | 'refsByItem'>;
}

export type InventoryService = ReturnType<typeof createInventoryService>;

export function createInventoryService({ database, audit }: { database: Database; audit: Audit }, links: Links) {
  /** Stock changes with the piece and the order they belong to. */
  async function describe(moves: repository.MovementRow[]): Promise<StockMove[]> {
    const [variants, refs] = await Promise.all([
      links.catalog().variants([...new Set(moves.map((move) => move.variantId))]),
      links.orders().refsByItem(moves.flatMap((move) => (move.orderItemId ? [move.orderItemId] : []))),
    ]);
    return moves.map((move) => {
      const variant = variants.find((item) => item.variantId === move.variantId);
      const orderRef = (move.orderItemId ? refs.get(move.orderItemId) : null) ?? null;
      const reason = move.note ?? DEFAULT_NOTE[KIND[move.reason]];
      return {
        id: move.id,
        at: move.createdAt.toISOString(),
        sku: variant?.sku ?? '—',
        productName: variant?.name ?? 'A removed piece',
        change: move.delta,
        kind: KIND[move.reason],
        reason: orderRef ? `${reason} (${orderRef})` : reason,
        orderRef,
      };
    });
  }

  return {
    async movements(variantId: string | undefined, page: number, pageSize: number) {
      if (variantId && !UUID.test(variantId)) throw notFound('That stock record was not found.');
      const { rows, total } = await repository.pageMovements(database.db, variantId, page, pageSize);
      return { items: await describe(rows), total };
    },

    async overview(): Promise<StockOverview> {
      const items = await repository.listItems(database.db);
      const [variants, moves, open, madeToOrder] = await Promise.all([
        links.catalog().variants(items.map((item) => item.variantId)),
        repository.recentMovements(database.db, 100),
        links.orders().openQuantities(items.map((item) => item.variantId)),
        links.catalog().madeToOrder(),
      ]);
      const byId = new Map(variants.map((variant) => [variant.variantId, variant]));
      const rows: StockRow[] = items.flatMap((item) => {
        const variant = byId.get(item.variantId);
        if (!variant) return [];
        return [
          {
            variantId: item.variantId,
            sku: variant.sku,
            productName: variant.name,
            variantLabel: variant.variantLabel ?? 'Standard',
            onHand: item.quantityOnHand,
            inOpenOrders: open.get(item.variantId) ?? 0,
            lowAt: item.lowStockThreshold,
          },
        ];
      });
      const history = await describe(moves);
      const counts = await links.orders().openOrderCounts(madeToOrder.map((item) => item.productId));
      const made: MadeToOrderRow[] = madeToOrder.map((item) => ({
        productId: item.productId,
        productName: item.name,
        accepting: item.accepting,
        leadTimeDays: item.leadTimeDays,
        openOrders: counts.get(item.productId) ?? 0,
      }));
      return { rows, moves: history, madeToOrder: made };
    },

    /** A change by the admin, with a reason (D14). The pieces can never go below zero. */
    async adjust(variantId: string, input: z.output<typeof stockAdjustSchema>, actor: Actor): Promise<StockRow> {
      if (!UUID.test(variantId)) throw notFound('That stock record was not found.');
      await database.withTx(async (tx) => {
        const before = await repository.lockItem(tx.db, variantId);
        if (!before) throw notFound('That stock record was not found.');
        const after = await repository.addStock(tx.db, variantId, input.change);
        if (after === null) {
          throw conflict(`There are only ${before.quantityOnHand} on hand, so ${Math.abs(input.change)} cannot be taken away.`);
        }
        await repository.insertMovement(tx.db, {
          variantId,
          delta: input.change,
          reason: REASON_OF[input.kind],
          actorUserId: actor.userId,
          note: input.reason,
        });
        await audit.record(
          tx,
          {
            actorUserId: actor.userId,
            actorRole: 'admin',
            action: 'inventory.adjusted',
            entityType: 'variant',
            entityId: variantId,
            before: { quantityOnHand: before.quantityOnHand },
            after: { quantityOnHand: after },
            reason: input.reason,
          },
          actor.context,
        );
      });
      const row = (await this.overview()).rows.find((item) => item.variantId === variantId);
      if (!row) throw notFound('That stock record was not found.');
      return row;
    },
  };
}
