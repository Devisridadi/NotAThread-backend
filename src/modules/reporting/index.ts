// reporting module: dashboard and report figures, and the audit log, all read through views.
import { shopPaths } from '@nat/contracts/paths';
import { auditQuerySchema, reportQuerySchema } from '@nat/contracts/reporting';
import { Router, type RequestHandler } from 'express';
import type { Auth } from '../../core/auth/auth';
import type { Database } from '../../core/db/database';
import { sendData, sendList } from '../../core/http/respond';
import { validate } from '../../core/validation/validate';
import { createReportingService } from './reporting.service';

export function createReportingModule({ database, auth }: { database: Database; auth: Auth }): { routes(): Router } {
  const service = createReportingService(database);
  return {
    routes() {
      const router = Router();
      const admin = [auth.loadSession('admin'), auth.requirePermission('admin:access')];
      const report = <T>(read: (query: ReturnType<typeof reportQuerySchema.parse>) => Promise<T>): RequestHandler => async (req, res) =>
        sendData(res, await read(validate(reportQuerySchema, req.query)));

      router.get(shopPaths.admin.reports.summary, ...admin, report(service.summary));
      router.get(shopPaths.admin.reports.salesMonthly, ...admin, report(async (query) => (await service.summary(query)).months));
      router.get(shopPaths.admin.reports.bestSellers, ...admin, report(async (query) => (await service.summary(query)).bestSellers));
      router.get(shopPaths.admin.reports.paymentsSummary, ...admin, report(service.payments));
      router.get(shopPaths.admin.reports.orders, ...admin, report(service.orders));
      router.get(shopPaths.admin.reports.attention, ...admin, (async (_req, res) => sendData(res, await service.attention())) satisfies RequestHandler);
      router.get(shopPaths.admin.reports.customers, ...admin, (async (_req, res) => sendData(res, await service.customers())) satisfies RequestHandler);
      router.get(shopPaths.admin.auditLogs, ...admin, (async (req, res) => {
        const query = validate(auditQuerySchema, req.query);
        sendList(res, await service.audit(query), query.page, query.pageSize);
      }) satisfies RequestHandler);
      return router;
    },
  };
}
