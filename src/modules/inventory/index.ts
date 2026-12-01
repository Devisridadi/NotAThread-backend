// inventory module: stock levels and movements. Stock changes for orders and adjustments come with orders.
import type { Database } from '../../core/db/database';
import type { InventoryPort } from '../../core/ports/inventory.port';
import * as repository from './inventory.repository';

export interface InventoryDeps {
  database: Database;
}

export function createInventoryModule({ database }: InventoryDeps): { port: InventoryPort } {
  const port: InventoryPort = {
    async levels(variantIds) {
      const rows = await repository.findLevels(database.db, variantIds);
      return new Map(rows.map((row) => [row.variantId, { quantity: row.quantityOnHand, lowStockThreshold: row.lowStockThreshold }]));
    },
    async open(tx, { variantId, quantity, lowStockThreshold, actorUserId }) {
      await repository.insertItem(tx.db, { variantId, quantityOnHand: quantity, lowStockThreshold });
      if (quantity > 0) {
        await repository.insertMovement(tx.db, {
          variantId,
          delta: quantity,
          reason: 'restock',
          actorUserId,
          note: 'Opening stock',
        });
      }
    },
  };
  return { port };
}
