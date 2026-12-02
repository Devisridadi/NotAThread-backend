import type { Database } from '../../core/db/database';
import { StockShortage, type InventoryPort } from '../../core/ports/inventory.port';
import * as repository from './inventory.repository';

export function createInventoryPort(database: Database): Omit<InventoryPort, 'lowStock'> {
  return {
    async levels(variantIds) {
      const rows = await repository.findLevels(database.db, variantIds);
      return new Map(rows.map((row) => [row.variantId, { quantity: row.quantityOnHand, lowStockThreshold: row.lowStockThreshold }]));
    },

    async open(tx, { variantId, quantity, lowStockThreshold, actorUserId }) {
      await repository.insertItem(tx.db, { variantId, quantityOnHand: quantity, lowStockThreshold });
      if (quantity > 0) {
        await repository.insertMovement(tx.db, { variantId, delta: quantity, reason: 'restock', actorUserId, note: 'Opening stock' });
      }
    },

    async take(tx, lines, actorUserId) {
      // Always in the same order, so two orders for the same pieces cannot wait on each other.
      for (const line of [...lines].sort((a, b) => a.variantId.localeCompare(b.variantId))) {
        const left = await repository.takeIfEnough(tx.db, line.variantId, line.quantity);
        if (left === null) throw new StockShortage(line.variantId, await repository.quantityOf(tx.db, line.variantId));
        await repository.insertMovement(tx.db, {
          variantId: line.variantId,
          delta: -line.quantity,
          reason: 'order_placed',
          orderItemId: line.orderItemId,
          actorUserId,
        });
      }
    },

    async restore(tx, lines, actorUserId) {
      for (const line of [...lines].sort((a, b) => a.variantId.localeCompare(b.variantId))) {
        // Pieces that keep no stock never had anything taken.
        if (!(await repository.wasTaken(tx.db, line.orderItemId))) continue;
        // The movement is recorded once for each order line, so a repeated cancellation adds nothing.
        const first = await repository.insertOrderMovement(tx.db, {
          variantId: line.variantId,
          delta: line.quantity,
          reason: 'order_cancelled',
          orderItemId: line.orderItemId,
          actorUserId,
        });
        if (first) await repository.addStock(tx.db, line.variantId, line.quantity);
      }
    },
  };
}
