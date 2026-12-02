// pricing module: the price calculation, offers and coupons, delivery areas and charges.
import type { Router } from 'express';
import type { Audit } from '../../core/audit/audit';
import type { Auth } from '../../core/auth/auth';
import type { Database, Tx } from '../../core/db/database';
import type { PricingPort } from '../../core/ports/pricing.port';
import type { Limiters } from '../../core/rate-limit/limiters';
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
  routes(limiters: Limiters): Router;
  /** Connects the orders module, which says how many orders a customer has placed. */
  connect(countOrders: (userId: string, tx?: Tx) => Promise<number>): void;
} {
  let countOrders: (userId: string, tx?: Tx) => Promise<number> = async () => {
    throw new Error('Orders are not connected to pricing.');
  };
  const service = createPricingService({ ...deps, countOrders: (userId, tx) => countOrders(userId, tx) });
  const controller = createPricingController(deps.auth, service);
  return {
    port: service.port,
    service,
    routes: (limiters) => pricingRoutes(controller, deps.auth, limiters),
    connect(count) {
      countOrders = count;
    },
  };
}
