import { recordPaymentSchema, recordRefundSchema, refundStatusSchema, voidPaymentSchema } from '@nat/contracts/payments';
import type { Request, RequestHandler, Response } from 'express';
import type { Auth } from '../../core/auth/auth';
import { sendData } from '../../core/http/respond';
import { validate } from '../../core/validation/validate';
import type { PaymentsService } from './payments.service';

export type PaymentsController = ReturnType<typeof createPaymentsController>;

export function createPaymentsController(auth: Auth, payments: PaymentsService) {
  const actor = (req: Request, res: Response) => ({ userId: auth.current(res).userId, context: auth.context(req, res) });
  const id = (req: Request) => String(req.params.id ?? '');
  return {
    ledger: (async (req, res) => sendData(res, await payments.ledger(id(req)))) satisfies RequestHandler,
    record: (async (req, res) =>
      sendData(res, await payments.record(validate(recordPaymentSchema, req.body), req.get('Idempotency-Key') ?? undefined, actor(req, res)), 201)) satisfies RequestHandler,
    void: (async (req, res) => sendData(res, await payments.void(id(req), validate(voidPaymentSchema, req.body).reason, actor(req, res)))) satisfies RequestHandler,
    refund: (async (req, res) => sendData(res, await payments.refund(validate(recordRefundSchema, req.body), actor(req, res)), 201)) satisfies RequestHandler,
    moveRefund: (async (req, res) => sendData(res, await payments.moveRefund(id(req), validate(refundStatusSchema, req.body), actor(req, res)))) satisfies RequestHandler,
  };
}
