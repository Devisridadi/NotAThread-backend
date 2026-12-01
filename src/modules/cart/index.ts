// cart module: the server cart (with the visitor cart merged at sign-in) and the wishlist.
import type { Router } from 'express';
import type { Auth } from '../../core/auth/auth';
import type { Database } from '../../core/db/database';
import type { CartPort } from '../../core/ports/cart.port';
import type { CatalogPort } from '../../core/ports/catalog.port';
import type { Limiters } from '../../core/rate-limit/limiters';
import { createCartController } from './cart.controller';
import { cartRoutes } from './cart.routes';
import { createCartService } from './cart.service';

export function createCartModule(deps: { database: Database; auth: Auth; catalog: CatalogPort }): {
  port: CartPort;
  routes(limiters: Limiters): Router;
} {
  const service = createCartService(deps);
  const controller = createCartController(deps.auth, service);
  return { port: service.port, routes: (limiters) => cartRoutes(controller, deps.auth, limiters) };
}
