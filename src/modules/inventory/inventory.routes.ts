import { shopPaths } from '@nat/contracts/paths';
import { Router } from 'express';
import type { Auth } from '../../core/auth/auth';
import type { InventoryController } from './inventory.controller';

export function inventoryRoutes(controller: InventoryController, auth: Auth): Router {
  const router = Router();
  const admin = [auth.loadSession('admin'), auth.requirePermission('admin:access')];
  router.get(shopPaths.admin.inventory, ...admin, controller.overview);
  router.post('/admin/inventory/:variantId/adjust', ...admin, auth.requireCsrf('admin'), controller.adjust);
  router.get(shopPaths.admin.stockMovements, ...admin, controller.movements);
  router.get(shopPaths.admin.materials, ...admin, controller.materials);
  router.post(shopPaths.admin.materials, ...admin, auth.requireCsrf('admin'), controller.createMaterial);
  router.patch('/admin/materials/:id', ...admin, auth.requireCsrf('admin'), controller.updateMaterial);
  router.post('/admin/materials/:id/usage', ...admin, auth.requireCsrf('admin'), controller.moveMaterial);
  return router;
}
