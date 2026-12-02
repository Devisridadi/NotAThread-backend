// inventory module: stock levels, taking and returning stock for orders, and manual changes.
import type { Router } from 'express';
import type { Audit } from '../../core/audit/audit';
import type { Auth } from '../../core/auth/auth';
import type { Database } from '../../core/db/database';
import type { CatalogPort } from '../../core/ports/catalog.port';
import type { InventoryPort } from '../../core/ports/inventory.port';
import type { OrdersPort } from '../../core/ports/orders.port';
import { createInventoryController } from './inventory.controller';
import { createInventoryPort } from './inventory.port';
import { inventoryRoutes } from './inventory.routes';
import { createInventoryService } from './inventory.service';
import { createMaterialsService } from './materials.service';

type InventoryOrders = Pick<OrdersPort, 'openQuantities' | 'openOrderCounts' | 'refsByItem' | 'refsById' | 'account'>;

export interface InventoryDeps {
  database: Database;
  audit: Audit;
  auth: Auth;
}

export function createInventoryModule(deps: InventoryDeps): {
  port: InventoryPort;
  routes(): Router;
  /** Connects the modules whose facts the stock screen shows. */
  connect(catalog: CatalogPort, orders: InventoryOrders): void;
} {
  const connected: { catalog: CatalogPort | null; orders: InventoryOrders | null } = {
    catalog: null,
    orders: null,
  };
  const need = <T>(value: T | null): T => {
    if (!value) throw new Error('The stock screen is not connected to the catalogue and orders.');
    return value;
  };
  const service = createInventoryService(deps, {
    catalog: () => need(connected.catalog),
    orders: () => need(connected.orders),
  });
  const materials = createMaterialsService(deps, () => need(connected.orders));
  const controller = createInventoryController(deps.auth, service, materials);
  return {
    port: {
      ...createInventoryPort(deps.database),
      async lowStock() {
        const [{ rows }, { materials: list }] = await Promise.all([service.overview(), materials.register()]);
        return [
          ...rows.filter((row) => row.onHand <= row.lowAt).map((row) => `${row.productName} (${row.variantLabel}): ${row.onHand === 0 ? 'sold out' : `${row.onHand} left`}`),
          ...list.filter((item) => item.isActive && item.onHand <= item.reorderAt).map((item) => `Material ${item.name}: ${item.onHand} ${item.unit} left`),
        ];
      },
    },
    routes: () => inventoryRoutes(controller, deps.auth),
    connect(catalog, orders) {
      connected.catalog = catalog;
      connected.orders = orders;
    },
  };
}
