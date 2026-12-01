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

export interface InventoryDeps {
  database: Database;
  audit: Audit;
  auth: Auth;
}

export function createInventoryModule(deps: InventoryDeps): {
  port: InventoryPort;
  routes(): Router;
  /** Connects the modules whose facts the stock screen shows. */
  connect(catalog: CatalogPort, orders: Pick<OrdersPort, 'openQuantities' | 'openOrderCounts'>): void;
} {
  const connected: { catalog: CatalogPort | null; orders: Pick<OrdersPort, 'openQuantities' | 'openOrderCounts'> | null } = {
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
  const controller = createInventoryController(deps.auth, service);
  return {
    port: createInventoryPort(deps.database),
    routes: () => inventoryRoutes(controller, deps.auth),
    connect(catalog, orders) {
      connected.catalog = catalog;
      connected.orders = orders;
    },
  };
}
