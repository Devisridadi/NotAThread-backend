import { emailLogQuerySchema } from '@nat/contracts/notifications';
import { shopPaths } from '@nat/contracts/paths';
import { Router, type RequestHandler, type Response } from 'express';
import type { Audit } from '../../core/audit/audit';
import type { Auth } from '../../core/auth/auth';
import { sendData, sendList, sendNothing } from '../../core/http/respond';
import { pageOf, validate } from '../../core/validation/validate';
import type { createNotificationsService } from './notifications.service';

export function notificationsRoutes(deps: { audit: Audit; auth: Auth }, service: ReturnType<typeof createNotificationsService>): Router {
  const { audit, auth } = deps;
  const router = Router();
  const customer = [auth.loadSession('customer'), auth.requirePermission('account:manage_own')];
  const customerChange = [...customer, auth.requireCsrf('customer')];
  const admin = [auth.loadSession('admin'), auth.requirePermission('admin:access')];
  const userId = (res: Response) => auth.current(res).userId;

  router.get(shopPaths.notifications.root, ...customer, (async (req, res) => {
    const { page, pageSize } = pageOf(req.query);
    sendList(res, await service.list(userId(res), page, pageSize), page, pageSize);
  }) satisfies RequestHandler);

  router.get(shopPaths.notifications.unreadCount, ...customer, (async (_req, res) =>
    sendData(res, { unread: await service.unread(userId(res)) })) satisfies RequestHandler);

  router.post(shopPaths.notifications.readAll, ...customerChange, (async (_req, res) => {
    await service.markAllRead(userId(res));
    sendNothing(res);
  }) satisfies RequestHandler);

  router.post('/notifications/:id/read', ...customerChange, (async (req, res) => {
    await service.markRead(userId(res), String(req.params.id ?? ''));
    sendNothing(res);
  }) satisfies RequestHandler);

  router.get(shopPaths.admin.emailDeliveries, ...admin, (async (req, res) => {
    const query = validate(emailLogQuerySchema, req.query);
    sendList(res, await service.deliveries(query.status, query.page, query.pageSize), query.page, query.pageSize);
  }) satisfies RequestHandler);

  router.post('/admin/email-deliveries/:id/retry', ...admin, auth.requireCsrf('admin'), (async (req, res) => {
    const entry = await service.retry(String(req.params.id ?? ''), (tx, delivery) =>
      audit.record(tx, { actorUserId: userId(res), actorRole: 'admin', action: 'email.retried', entityType: 'email', entityId: delivery.id, after: { template: delivery.template } }, auth.context(req, res)),
    );
    sendData(res, entry);
  }) satisfies RequestHandler);

  return router;
}
