// content module: landing and home page content, business settings, the contact form and enquiries.
import type { Router } from 'express';
import type { Auth } from '../../core/auth/auth';
import type { AlertsPort } from '../../core/ports/alerts.port';
import type { Limiters } from '../../core/rate-limit/limiters';
import { contentRoutes } from './content.routes';
import { createContentService, type ContentDeps } from './content.service';

export function createContentModule(deps: ContentDeps & { auth: Auth }): { alerts: AlertsPort; routes(limiters: Limiters): Router } {
  const service = createContentService(deps);
  return { alerts: service.alerts, routes: (limiters) => contentRoutes(service, deps.auth, limiters) };
}
