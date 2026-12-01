import { stockAdjustSchema } from '@nat/contracts/inventory';
import type { Request, RequestHandler, Response } from 'express';
import type { Auth } from '../../core/auth/auth';
import { sendData } from '../../core/http/respond';
import { validate } from '../../core/validation/validate';
import type { InventoryService } from './inventory.service';

export type InventoryController = ReturnType<typeof createInventoryController>;

export function createInventoryController(auth: Auth, inventory: InventoryService) {
  const actor = (req: Request, res: Response) => ({ userId: auth.current(res).userId, context: auth.context(req, res) });
  return {
    overview: (async (_req, res) => sendData(res, await inventory.overview())) satisfies RequestHandler,
    adjust: (async (req, res) =>
      sendData(res, await inventory.adjust(String(req.params.variantId ?? ''), validate(stockAdjustSchema, req.body), actor(req, res)))) satisfies RequestHandler,
  };
}
