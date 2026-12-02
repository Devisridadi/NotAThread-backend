// payments module: the money record of each order, voids, refunds and the balance worked out from them.
import type { Router } from 'express';
import type { Auth } from '../../core/auth/auth';
import type { PaymentsPort } from '../../core/ports/payments.port';
import { createPaymentsController } from './payments.controller';
import { paymentsRoutes } from './payments.routes';
import { createPaymentsService, type PaymentsDeps } from './payments.service';

export function createPaymentsModule(deps: PaymentsDeps & { auth: Auth }): { port: PaymentsPort; routes(): Router } {
  const service = createPaymentsService(deps);
  return { port: service.port, routes: () => paymentsRoutes(createPaymentsController(deps.auth, service), deps.auth) };
}
