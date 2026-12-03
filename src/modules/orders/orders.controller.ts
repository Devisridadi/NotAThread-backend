import {
  adminCancelSchema,
  adminOrderQuerySchema,
  customerCancelSchema,
  deliveryUpdateSchema,
  manualOrderSchema,
  orderNoteSchema,
  placeOrderSchema,
  quoteRequestSchema,
  statusChangeSchema,
} from '@nat/contracts/orders';
import type { Request, RequestHandler, Response } from 'express';
import type { Auth } from '../../core/auth/auth';
import { sendData } from '../../core/http/respond';
import { validate } from '../../core/validation/validate';
import type { createOrdersAdmin } from './orders.admin';
import type { OrdersService } from './orders.service';

const wholeNumber = (value: unknown, fallback: number, max: number) => {
  const number = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : fallback;
  return Math.min(Math.max(number, 1), max);
};

export type OrdersController = ReturnType<typeof createOrdersController>;

export function createOrdersController(auth: Auth, orders: OrdersService, admin: ReturnType<typeof createOrdersAdmin>) {
  const userId = (res: Response) => auth.current(res).userId;
  const actor = (req: Request, res: Response) => ({ userId: userId(res), context: auth.context(req, res) });
  const ref = (req: Request) => String(req.params.ref ?? req.params.id ?? '');

  return {
    quote: (async (req, res) => sendData(res, await orders.quote(userId(res), validate(quoteRequestSchema, req.body)))) satisfies RequestHandler,

    place: (async (req, res) => {
      const result = await orders.place(userId(res), validate(placeOrderSchema, req.body), req.get('Idempotency-Key') ?? undefined, auth.context(req, res));
      sendData(res, result.body, result.status);
    }) satisfies RequestHandler,

    receipt: (async (req, res) => sendData(res, await orders.receipt(userId(res), ref(req)))) satisfies RequestHandler,
    adminReceipt: (async (req, res) => sendData(res, await admin.receipt(ref(req)))) satisfies RequestHandler,

    list: (async (req, res) => {
      const page = wholeNumber(req.query.page, 1, 10_000);
      const pageSize = wholeNumber(req.query.pageSize, 20, 100);
      const { items, total } = req.query.detail === 'full' ? await orders.listDetails(userId(res), page, pageSize) : await orders.list(userId(res), page, pageSize);
      res.json({
        data: items,
        meta: { requestId: res.locals.requestId as string, pagination: { page, pageSize, totalItems: total, totalPages: Math.max(1, Math.ceil(total / pageSize)) } },
      });
    }) satisfies RequestHandler,

    get: (async (req, res) => sendData(res, await orders.get(userId(res), ref(req)))) satisfies RequestHandler,
    cancel: (async (req, res) =>
      sendData(res, await orders.cancel(userId(res), ref(req), validate(customerCancelSchema, req.body).reason, auth.context(req, res)))) satisfies RequestHandler,

    adminList: (async (req, res) => {
      const query = validate(adminOrderQuerySchema, req.query);
      const { items, total } = query.detail === 'full' ? await admin.listFull(query) : await admin.list(query);
      res.json({
        data: items,
        meta: { requestId: res.locals.requestId as string, pagination: { page: query.page, pageSize: query.pageSize, totalItems: total, totalPages: Math.max(1, Math.ceil(total / query.pageSize)) } },
      });
    }) satisfies RequestHandler,
    adminCreate: (async (req, res) =>
      sendData(res, await admin.create(validate(manualOrderSchema, req.body), req.get('Idempotency-Key') ?? undefined, actor(req, res)), 201)) satisfies RequestHandler,
    adminGet: (async (req, res) => sendData(res, await admin.get(ref(req)))) satisfies RequestHandler,
    changeStatus: (async (req, res) => sendData(res, await admin.changeStatus(ref(req), validate(statusChangeSchema, req.body), actor(req, res)))) satisfies RequestHandler,
    adminCancel: (async (req, res) => sendData(res, await admin.cancel(ref(req), validate(adminCancelSchema, req.body), actor(req, res)))) satisfies RequestHandler,
    note: (async (req, res) => sendData(res, await admin.addNote(ref(req), validate(orderNoteSchema, req.body).body, actor(req, res)), 201)) satisfies RequestHandler,
    delivery: (async (req, res) => sendData(res, await admin.updateDelivery(ref(req), validate(deliveryUpdateSchema, req.body), actor(req, res)))) satisfies RequestHandler,
  };
}
