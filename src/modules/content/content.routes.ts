import { contactSchema, enquiryNoteSchema, enquiryStatusSchema, publishContentSchema, settingsSchema } from '@nat/contracts/content/site';
import { shopPaths } from '@nat/contracts/paths';
import { Router, type Request, type RequestHandler, type Response } from 'express';
import type { Auth } from '../../core/auth/auth';
import { sendData, sendList } from '../../core/http/respond';
import type { Limiters } from '../../core/rate-limit/limiters';
import { pageOf, validate } from '../../core/validation/validate';
import type { ContentService } from './content.service';

export function contentRoutes(content: ContentService, auth: Auth, limiters: Limiters): Router {
  const router = Router();
  const admin = [auth.loadSession('admin'), auth.requirePermission('admin:access')];
  const adminChange = [...admin, auth.requireCsrf('admin')];
  const actor = (req: Request, res: Response) => ({ userId: auth.current(res).userId, context: auth.context(req, res) });
  const id = (req: Request) => String(req.params.id ?? '');

  // Public reads.
  router.get(shopPaths.content.landing, limiters.publicReads, (async (_req, res) => sendData(res, await content.published('landing'))) satisfies RequestHandler);
  router.get(shopPaths.content.home, limiters.publicReads, (async (_req, res) => sendData(res, await content.published('home'))) satisfies RequestHandler);
  router.get(shopPaths.siteSettings, limiters.publicReads, (async (_req, res) => sendData(res, await content.site())) satisfies RequestHandler);

  // Visitors and signed-in customers alike; each needs the page's own token.
  router.post(shopPaths.contact, auth.loadSession('customer'), auth.requireCsrf('customer'), limiters.contact, (async (req, res) => {
    await content.contact(validate(contactSchema, req.body));
    sendData(res, { message: 'Thank you. We have your message and will reply by email.' }, 201);
  }) satisfies RequestHandler);

  router.get(shopPaths.admin.content, ...admin, (async (_req, res) => sendData(res, await content.editor())) satisfies RequestHandler);
  router.put(shopPaths.admin.content, ...adminChange, (async (req, res) => sendData(res, await content.publish(validate(publishContentSchema, req.body), actor(req, res)))) satisfies RequestHandler);
  router.get(shopPaths.admin.siteSettings, ...admin, (async (_req, res) => sendData(res, await content.settings())) satisfies RequestHandler);
  router.put(shopPaths.admin.siteSettings, ...adminChange, (async (req, res) => sendData(res, await content.saveSettings(validate(settingsSchema, req.body), actor(req, res)))) satisfies RequestHandler);

  router.get(shopPaths.admin.enquiries, ...admin, (async (req, res) => {
    const { page, pageSize } = pageOf(req.query);
    sendList(res, await content.enquiries(page, pageSize), page, pageSize);
  }) satisfies RequestHandler);
  router.patch('/admin/enquiries/:id', ...adminChange, (async (req, res) =>
    sendData(res, await content.setEnquiryStatus(id(req), validate(enquiryStatusSchema, req.body).status, actor(req, res)))) satisfies RequestHandler);
  router.post('/admin/enquiries/:id/notes', ...adminChange, (async (req, res) =>
    sendData(res, await content.addEnquiryNote(id(req), validate(enquiryNoteSchema, req.body).body, actor(req, res)), 201)) satisfies RequestHandler);
  return router;
}
