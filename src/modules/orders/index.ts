// orders module: checkout, Cash on Delivery orders, cancellation, tracking and the admin's order management.
import type { Router } from 'express';
import type { Auth } from '../../core/auth/auth';
import type { OrdersPort } from '../../core/ports/orders.port';
import type { PaymentsPort } from '../../core/ports/payments.port';
import type { Limiters } from '../../core/rate-limit/limiters';
import { createOrdersAdmin } from './orders.admin';
import { createOrdersController } from './orders.controller';
import { ordersRoutes } from './orders.routes';
import { createOrdersService, type OrdersDeps } from './orders.service';

export function createOrdersModule(input: Omit<OrdersDeps, 'payments'> & { auth: Auth }): {
  port: OrdersPort;
  routes(limiters: Limiters): Router;
  connect(payments: PaymentsPort): void;
  /** For the worker. */
  generateReceipt(orderId: string): Promise<void>;
} {
  const connected: { payments: PaymentsPort | null } = { payments: null };
  const deps = {
    ...input,
    payments: () => {
      if (!connected.payments) throw new Error('Orders are not connected to payments.');
      return connected.payments;
    },
  };
  const service = createOrdersService(deps);
  const admin = createOrdersAdmin(deps, service);
  const controller = createOrdersController(deps.auth, service, admin);
  return {
    port: service.port,
    generateReceipt: (orderId) => service.receipts.generate(orderId),
    routes: (limiters) => ordersRoutes(controller, deps.auth, limiters),
    connect: (payments) => {
      connected.payments = payments;
    },
  };
}
