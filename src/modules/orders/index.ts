// orders module: checkout, Cash on Delivery orders, cancellation, tracking and the admin's order management.
import type { Router } from 'express';
import type { Auth } from '../../core/auth/auth';
import type { OrdersPort } from '../../core/ports/orders.port';
import type { Limiters } from '../../core/rate-limit/limiters';
import { createOrdersAdmin } from './orders.admin';
import { createOrdersController } from './orders.controller';
import { ordersRoutes } from './orders.routes';
import { createOrdersService, type OrdersDeps } from './orders.service';

export function createOrdersModule(deps: OrdersDeps & { auth: Auth }): { port: OrdersPort; routes(limiters: Limiters): Router } {
  const service = createOrdersService(deps);
  const admin = createOrdersAdmin(deps, service);
  const controller = createOrdersController(deps.auth, service, admin);
  return { port: service.port, routes: (limiters) => ordersRoutes(controller, deps.auth, limiters) };
}
