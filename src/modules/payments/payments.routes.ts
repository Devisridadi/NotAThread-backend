import { shopPaths } from '@nat/contracts/paths';
import { Router } from 'express';
import type { Auth } from '../../core/auth/auth';
import type { PaymentsController } from './payments.controller';

/** Money records are the admin's alone. Customers see their paid amount and balance on the order. */
export function paymentsRoutes(controller: PaymentsController, auth: Auth): Router {
  const router = Router();
  const admin = [auth.loadSession('admin'), auth.requirePermission('admin:access')];
  const change = [...admin, auth.requireCsrf('admin')];
  router.get('/admin/orders/:id/payments', ...admin, controller.ledger);
  router.post(shopPaths.admin.payments, ...change, controller.record);
  router.post('/admin/payments/:id/void', ...change, controller.void);
  router.post(shopPaths.admin.refunds, ...change, controller.refund);
  router.patch('/admin/refunds/:id', ...change, controller.moveRefund);
  return router;
}
