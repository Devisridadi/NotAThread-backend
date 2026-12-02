import { shopPaths } from '@nat/contracts/paths';
import { Router } from 'express';
import type { Auth } from '../../core/auth/auth';
import type { Limiters } from '../../core/rate-limit/limiters';
import type { CatalogController } from './catalog.controller';

export function catalogRoutes(controller: CatalogController, auth: Auth, limiters: Limiters): Router {
  const router = Router();
  const admin = [auth.loadSession('admin'), auth.requirePermission('admin:access')];
  const change = [...admin, auth.requireCsrf('admin')];
  const { admin: a } = shopPaths;

  router.get(shopPaths.collections, limiters.publicReads, controller.collections);
  router.get(`${shopPaths.collections}/:slug`, limiters.publicReads, controller.collection);
  router.get(shopPaths.products, limiters.publicReads, controller.products);
  router.get(`${shopPaths.products}/:slug`, limiters.publicReads, controller.product);

  router.get(a.collections, ...admin, controller.adminCollections);
  router.post(a.collections, ...change, controller.createCollection);
  router.post(a.collectionsReorder, ...change, controller.reorderCollections);
  router.put(`${a.collections}/:id`, ...change, controller.updateCollection);

  router.get(a.subcategories, ...admin, controller.adminSubcategories);
  router.post(a.subcategories, ...change, controller.createSubcategory);
  router.post(a.subcategoriesReorder, ...change, controller.reorderSubcategories);
  router.put(`${a.subcategories}/:id`, ...change, controller.updateSubcategory);

  router.get(a.products, ...admin, controller.adminProducts);
  router.post(a.products, ...change, controller.createProduct);
  router.get(`${a.products}/:id`, ...admin, controller.adminProduct);
  router.put(`${a.products}/:id`, ...change, controller.updateProduct);
  router.post(`${a.products}/:id/publish`, ...change, controller.setStatus('published'));
  router.post(`${a.products}/:id/unpublish`, ...change, controller.setStatus('draft'));
  router.post(`${a.products}/:id/archive`, ...change, controller.setStatus('archived'));
  router.post(`${a.products}/:id/feature`, ...change, controller.feature);
  router.post(`${a.products}/:id/accepting`, ...change, controller.accepting);
  return router;
}
