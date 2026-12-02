import { shopPaths } from '@nat/contracts/paths';
import { Router } from 'express';
import type { Auth } from '../../core/auth/auth';
import type { PricingController } from './pricing.controller';

export function pricingRoutes(controller: PricingController, auth: Auth): Router {
  const router = Router();
  const admin = [auth.loadSession('admin'), auth.requirePermission('admin:access')];
  const change = [...admin, auth.requireCsrf('admin')];
  const { admin: a } = shopPaths;

  router.get(shopPaths.offers, controller.offers);
  router.get(shopPaths.serviceAreaCheck, controller.areaCheck);

  router.get(a.promotions, ...admin, controller.promotions);
  router.post(a.promotions, ...change, controller.createPromotion);
  router.put(`${a.promotions}/:id`, ...change, controller.updatePromotion);

  router.get(a.serviceAreas, ...admin, controller.delivery);
  router.post(a.serviceAreas, ...change, controller.createArea);
  router.put(`${a.serviceAreas}/:id`, ...change, controller.updateArea);
  router.delete(`${a.serviceAreas}/:id`, ...change, controller.removeArea);
  router.put(a.deliveryRules, ...change, controller.saveRules);
  return router;
}
