import { shopPaths } from '@nat/contracts/paths';
import { Router } from 'express';
import type { Auth } from '../../core/auth/auth';
import type { Limiters } from '../../core/rate-limit/limiters';
import type { createCartController } from './cart.controller';

export function cartRoutes(controller: ReturnType<typeof createCartController>, auth: Auth, limiters: Limiters): Router {
  const router = Router();
  const read = [auth.loadSession('customer'), auth.requirePermission('account:manage_own')];
  const change = [...read, auth.requireCsrf('customer'), limiters.cartChanges];
  const { cart, wishlist } = shopPaths;

  router.get(cart.root, ...read, controller.view);
  router.put(cart.items, ...change, controller.add);
  router.patch('/cart/items/:id', ...change, controller.setQuantity);
  router.delete('/cart/items/:id', ...change, controller.remove);
  router.post(cart.merge, ...change, controller.merge);

  router.get(wishlist.root, ...read, controller.wishlist);
  router.put('/wishlist/items/:productId', ...change, controller.wish);
  router.delete('/wishlist/items/:productId', ...change, controller.unwish);
  return router;
}
