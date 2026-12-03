import { shopPaths } from '@nat/contracts/paths';
import { Router } from 'express';
import type { Auth } from '../../core/auth/auth';
import type { Limiters } from '../../core/rate-limit/limiters';
import type { OrdersController } from './orders.controller';

export function ordersRoutes(controller: OrdersController, auth: Auth, limiters: Limiters): Router {
  const router = Router();
  const customer = [auth.loadSession('customer'), auth.requirePermission('account:manage_own')];
  const customerChange = [...customer, auth.requireCsrf('customer')];
  const admin = [auth.loadSession('admin'), auth.requirePermission('admin:access')];
  const adminChange = [...admin, auth.requireCsrf('admin')];

  router.post(shopPaths.checkout.quote, ...customerChange, limiters.checkout, controller.quote);
  router.post(shopPaths.orders.root, ...customerChange, limiters.placeOrder, controller.place);
  router.get(shopPaths.orders.root, ...customer, controller.list);
  router.get('/orders/:ref', ...customer, controller.get);
  router.post('/orders/:ref/cancel', ...customerChange, limiters.placeOrder, controller.cancel);
  router.get('/orders/:ref/receipt', ...customer, controller.receipt);
  router.get('/admin/orders/:id/receipt', ...admin, controller.adminReceipt);

  router.get(shopPaths.admin.orders, ...admin, controller.adminList);
  router.post(shopPaths.admin.orders, ...adminChange, controller.adminCreate);
  router.get('/admin/orders/:id', ...admin, controller.adminGet);
  router.post('/admin/orders/:id/status', ...adminChange, controller.changeStatus);
  router.patch('/admin/orders/:id/delivery', ...adminChange, controller.delivery);
  router.post('/admin/orders/:id/cancel', ...adminChange, controller.adminCancel);
  router.post('/admin/orders/:id/notes', ...adminChange, controller.note);
  return router;
}
