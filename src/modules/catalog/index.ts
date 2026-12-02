// catalog module: collections, subcategories, products, variants and pictures.
import type { Router } from 'express';
import type { Audit } from '../../core/audit/audit';
import type { Auth } from '../../core/auth/auth';
import type { Database } from '../../core/db/database';
import type { FilesPort } from '../../core/ports/files.port';
import type { InventoryPort } from '../../core/ports/inventory.port';
import type { CatalogPort } from '../../core/ports/catalog.port';
import type { Limiters } from '../../core/rate-limit/limiters';
import type { Queue } from '../../core/queue/queue';
import { createCatalogAdmin } from './catalog.admin';
import { createCatalogPort } from './catalog.port';
import { createCatalogController } from './catalog.controller';
import { catalogRoutes } from './catalog.routes';
import { createCatalogService } from './catalog.service';

export interface CatalogDeps {
  database: Database;
  audit: Audit;
  auth: Auth;
  queue: Queue;
  files: FilesPort;
  inventory: InventoryPort;
}

export function createCatalogModule(deps: CatalogDeps): { port: CatalogPort; routes(limiters: Limiters): Router } {
  const catalog = createCatalogService(deps);
  const admin = createCatalogAdmin(deps);
  const controller = createCatalogController({ auth: deps.auth, catalog, admin });
  return { port: createCatalogPort(deps), routes: (limiters) => catalogRoutes(controller, deps.auth, limiters) };
}
