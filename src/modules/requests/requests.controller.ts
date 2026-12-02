import {
  acceptQuotationSchema,
  adminRequestQuerySchema,
  adminRequestStatusSchema,
  quotationSchema,
  rejectQuotationSchema,
  requestMessageSchema,
  requestNoteSchema,
  submitRequestSchema,
  withdrawRequestSchema,
} from '@nat/contracts/requests';
import type { Request, RequestHandler, Response } from 'express';
import type { Auth } from '../../core/auth/auth';
import { notFound } from '../../core/errors/app-error';
import { sendData, sendList } from '../../core/http/respond';
import { pageOf, validate } from '../../core/validation/validate';
import type { createRequestsAdmin } from './requests.admin';
import type { RequestsService } from './requests.service';

export type RequestsController = ReturnType<typeof createRequestsController>;

export function createRequestsController(auth: Auth, requests: RequestsService, admin: ReturnType<typeof createRequestsAdmin>) {
  const userId = (res: Response) => auth.current(res).userId;
  const actor = (req: Request, res: Response) => ({ userId: userId(res), context: auth.context(req, res) });
  const ref = (req: Request) => String(req.params.ref ?? req.params.id ?? '');
  const version = (req: Request) => {
    const value = String(req.params.version ?? '');
    if (!/^\d{1,4}$/.test(value)) throw notFound('That quotation was not found.');
    return Number(value);
  };

  return {
    submit: (async (req, res) => {
      const result = await requests.submit(userId(res), validate(submitRequestSchema, req.body), req.get('Idempotency-Key') ?? undefined, auth.context(req, res));
      sendData(res, result.body, result.status);
    }) satisfies RequestHandler,
    list: (async (req, res) => {
      const { page, pageSize } = pageOf(req.query);
      sendList(res, await requests.list(userId(res), page, pageSize), page, pageSize);
    }) satisfies RequestHandler,
    get: (async (req, res) => sendData(res, await requests.get(userId(res), ref(req)))) satisfies RequestHandler,
    message: (async (req, res) =>
      sendData(res, await requests.message(userId(res), ref(req), validate(requestMessageSchema, req.body), auth.context(req, res)), 201)) satisfies RequestHandler,
    withdraw: (async (req, res) =>
      sendData(res, await requests.withdraw(userId(res), ref(req), validate(withdrawRequestSchema, req.body).reason, auth.context(req, res)))) satisfies RequestHandler,
    accept: (async (req, res) =>
      sendData(res, await requests.accept(userId(res), ref(req), version(req), validate(acceptQuotationSchema, req.body), auth.context(req, res)))) satisfies RequestHandler,
    reject: (async (req, res) =>
      sendData(res, await requests.reject(userId(res), ref(req), version(req), validate(rejectQuotationSchema, req.body).reason, auth.context(req, res)))) satisfies RequestHandler,

    adminList: (async (req, res) => {
      const query = validate(adminRequestQuerySchema, req.query);
      sendList(res, await admin.list(query), query.page, query.pageSize);
    }) satisfies RequestHandler,
    adminGet: (async (req, res) => sendData(res, await admin.get(ref(req)))) satisfies RequestHandler,
    adminStatus: (async (req, res) => sendData(res, await admin.changeStatus(ref(req), validate(adminRequestStatusSchema, req.body), actor(req, res)))) satisfies RequestHandler,
    createQuotation: (async (req, res) => sendData(res, await admin.createQuotation(ref(req), validate(quotationSchema, req.body), actor(req, res)), 201)) satisfies RequestHandler,
    updateQuotation: (async (req, res) => sendData(res, await admin.updateQuotation(ref(req), version(req), validate(quotationSchema, req.body), actor(req, res)))) satisfies RequestHandler,
    sendQuotation: (async (req, res) => sendData(res, await admin.sendQuotation(ref(req), version(req), actor(req, res)))) satisfies RequestHandler,
    adminMessage: (async (req, res) => sendData(res, await admin.message(ref(req), validate(requestMessageSchema, req.body), actor(req, res)), 201)) satisfies RequestHandler,
    adminNote: (async (req, res) => sendData(res, await admin.addNote(ref(req), validate(requestNoteSchema, req.body).body, actor(req, res)), 201)) satisfies RequestHandler,
  };
}
