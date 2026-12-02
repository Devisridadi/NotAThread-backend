import { shopPaths } from '@nat/contracts/paths';
import { Router } from 'express';
import type { Auth } from '../../core/auth/auth';
import type { Limiters } from '../../core/rate-limit/limiters';
import type { RequestsController } from './requests.controller';

export function requestsRoutes(controller: RequestsController, auth: Auth, limiters: Limiters): Router {
  const router = Router();
  const customer = [auth.loadSession('customer'), auth.requirePermission('account:manage_own')];
  const customerChange = [...customer, auth.requireCsrf('customer')];
  const admin = [auth.loadSession('admin'), auth.requirePermission('admin:access')];
  const adminChange = [...admin, auth.requireCsrf('admin')];

  router.post(shopPaths.customOrders.root, ...customerChange, limiters.submitRequest, controller.submit);
  router.get(shopPaths.customOrders.root, ...customer, controller.list);
  router.get('/custom-orders/:ref', ...customer, controller.get);
  router.post('/custom-orders/:ref/messages', ...customerChange, limiters.messages, controller.message);
  router.post('/custom-orders/:ref/withdraw', ...customerChange, limiters.messages, controller.withdraw);
  router.post('/custom-orders/:ref/quotations/:version/accept', ...customerChange, limiters.messages, controller.accept);
  router.post('/custom-orders/:ref/quotations/:version/reject', ...customerChange, limiters.messages, controller.reject);

  router.get(shopPaths.admin.customOrders, ...admin, controller.adminList);
  router.get('/admin/custom-orders/:id', ...admin, controller.adminGet);
  router.post('/admin/custom-orders/:id/status', ...adminChange, controller.adminStatus);
  router.post('/admin/custom-orders/:id/quotations', ...adminChange, controller.createQuotation);
  router.patch('/admin/custom-orders/:id/quotations/:version', ...adminChange, controller.updateQuotation);
  router.post('/admin/custom-orders/:id/quotations/:version/send', ...adminChange, controller.sendQuotation);
  router.post('/admin/custom-orders/:id/messages', ...adminChange, controller.adminMessage);
  router.post('/admin/custom-orders/:id/notes', ...adminChange, controller.adminNote);
  return router;
}
