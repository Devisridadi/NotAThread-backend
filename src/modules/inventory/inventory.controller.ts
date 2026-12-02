import { materialMoveSchema, materialSchema, materialUpdateSchema, stockAdjustSchema } from '@nat/contracts/inventory';
import type { Request, RequestHandler, Response } from 'express';
import type { Auth } from '../../core/auth/auth';
import { sendData, sendList } from '../../core/http/respond';
import { pageOf, validate } from '../../core/validation/validate';
import type { InventoryService } from './inventory.service';
import type { MaterialsService } from './materials.service';

export type InventoryController = ReturnType<typeof createInventoryController>;

export function createInventoryController(auth: Auth, inventory: InventoryService, materials: MaterialsService) {
  const actor = (req: Request, res: Response) => ({ userId: auth.current(res).userId, context: auth.context(req, res) });
  return {
    overview: (async (_req, res) => sendData(res, await inventory.overview())) satisfies RequestHandler,
    movements: (async (req, res) => {
      const { page, pageSize } = pageOf(req.query);
      const variantId = typeof req.query.variantId === 'string' ? req.query.variantId : undefined;
      sendList(res, await inventory.movements(variantId, page, pageSize), page, pageSize);
    }) satisfies RequestHandler,
    materials: (async (_req, res) => sendData(res, await materials.register())) satisfies RequestHandler,
    createMaterial: (async (req, res) => sendData(res, await materials.create(validate(materialSchema, req.body), actor(req, res)), 201)) satisfies RequestHandler,
    updateMaterial: (async (req, res) =>
      sendData(res, await materials.update(String(req.params.id ?? ''), validate(materialUpdateSchema, req.body), actor(req, res)))) satisfies RequestHandler,
    moveMaterial: (async (req, res) =>
      sendData(res, await materials.move(String(req.params.id ?? ''), validate(materialMoveSchema, req.body), actor(req, res)), 201)) satisfies RequestHandler,
    adjust: (async (req, res) =>
      sendData(res, await inventory.adjust(String(req.params.variantId ?? ''), validate(stockAdjustSchema, req.body), actor(req, res)))) satisfies RequestHandler,
  };
}
