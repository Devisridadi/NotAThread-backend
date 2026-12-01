// pricing module: the price calculation, offers and coupons, delivery areas and charges.
import type { Router } from 'express';
import type { Audit } from '../../core/audit/audit';
import type { Auth } from '../../core/auth/auth';
import type { Database } from '../../core/db/database';
import type { PricingPort } from '../../core/ports/pricing.port';
import type { Queue } from '../../core/queue/queue';
import { createPricingController } from './pricing.controller';
import { pricingRoutes } from './pricing.routes';
import { createPricingService, type PricingService } from './pricing.service';

export interface PricingModuleDeps {
  database: Database;
  audit: Audit;
  auth: Auth;
  queue: Queue;
}

export function createPricingModule(deps: PricingModuleDeps): {
  port: PricingPort;
  service: PricingService;
  routes(): Router;
  /** Connects the orders module, which says how many orders a customer has placed. */
  connect(countOrders: (userId: string) => Promise<number>): void;
} {
  let countOrders: (userId: string) => Promise<number> = async () => {
    throw new Error('Orders are not connected to pricing.');
  };
  const service = createPricingService({ ...deps, countOrders: (userId) => countOrders(userId) });
  const controller = createPricingController(deps.auth, service);
  return {
    port: service.port,
    service,
    routes: () => pricingRoutes(controller, deps.auth),
    connect(count) {
      countOrders = count;
    },
  };
}
