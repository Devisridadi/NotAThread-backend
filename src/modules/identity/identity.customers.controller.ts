import { customerQuerySchema, customerResetSchema, customerStatusSchema } from '@nat/contracts/identity/admin';
import type { Request, RequestHandler, Response } from 'express';
import type { Auth } from '../../core/auth/auth';
import { sendData, sendList } from '../../core/http/respond';
import { validate } from '../../core/validation/validate';
import type { createCustomerAdmin } from './identity.customers';

export function customersController(auth: Auth, customers: ReturnType<typeof createCustomerAdmin>) {
  const actor = (req: Request, res: Response) => ({ userId: auth.current(res).userId, context: auth.context(req, res) });
  const id = (req: Request) => String(req.params.id ?? '');
  return {
    list: (async (req, res) => {
      const query = validate(customerQuerySchema, req.query);
      sendList(res, await customers.list(query), query.page, query.pageSize);
    }) satisfies RequestHandler,
    get: (async (req, res) => sendData(res, await customers.get(id(req)))) satisfies RequestHandler,
    setStatus: (async (req, res) => sendData(res, await customers.setStatus(id(req), validate(customerStatusSchema, req.body), actor(req, res)))) satisfies RequestHandler,
    sendReset: (async (req, res) => sendData(res, await customers.sendReset(id(req), validate(customerResetSchema, req.body).reason, actor(req, res)))) satisfies RequestHandler,
  };
}
