import { shopPaths } from '@nat/contracts/paths';
import { Router } from 'express';
import type { Auth } from '../../core/auth/auth';
import type { Limiters } from '../../core/rate-limit/limiters';
import type { FilesController } from './files.controller';

export function filesRoutes(controller: FilesController, auth: Auth, limiters: Limiters): Router {
  const router = Router();
  const customer = [auth.loadSession('customer'), auth.requirePermission('account:manage_own')];
  const admin = [auth.loadSession('admin'), auth.requirePermission('admin:access')];
  const { files, admin: a } = shopPaths;

  router.post(files.presign, ...customer, auth.requireCsrf('customer'), limiters.uploads, controller.presign);
  router.post('/files/:id/confirm', ...customer, auth.requireCsrf('customer'), controller.confirm);
  router.get('/files/:id/url', ...customer, controller.privateUrl);
  router.get('/files/:id', ...customer, controller.status);

  router.post(a.files.presign, ...admin, auth.requireCsrf('admin'), limiters.uploads, controller.presign);
  router.post('/admin/files/:id/confirm', ...admin, auth.requireCsrf('admin'), controller.confirm);
  router.get('/admin/files/:id/url', ...admin, controller.privateUrl);
  router.get('/admin/files/:id', ...admin, controller.status);
  return router;
}
