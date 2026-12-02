import { areaCheckQuerySchema, deliveryRulesInputSchema, offersQuerySchema, promotionInputSchema, serviceAreaInputSchema } from '@nat/contracts/pricing';
import type { Request, RequestHandler, Response } from 'express';
import type { Auth } from '../../core/auth/auth';
import { sendData, sendNothing } from '../../core/http/respond';
import { validate } from '../../core/validation/validate';
import type { Actor, PricingService } from './pricing.service';

export type PricingController = ReturnType<typeof createPricingController>;

export function createPricingController(auth: Auth, pricing: PricingService) {
  const actor = (req: Request, res: Response): Actor => ({ userId: auth.current(res).userId, context: auth.context(req, res) });
  const id = (req: Request) => String(req.params.id ?? '');
  return {
    offers: (async (req, res) => {
      const query = validate(offersQuerySchema, req.query);
      sendData(res, await pricing.offers(query.placement, query.ids));
    }) satisfies RequestHandler,
    areaCheck: (async (req, res) => sendData(res, await pricing.checkArea(validate(areaCheckQuerySchema, req.query).pin))) satisfies RequestHandler,

    promotions: (async (_req, res) => sendData(res, await pricing.listPromotions())) satisfies RequestHandler,
    createPromotion: (async (req, res) => sendData(res, await pricing.createPromotion(validate(promotionInputSchema, req.body), actor(req, res)), 201)) satisfies RequestHandler,
    updatePromotion: (async (req, res) => sendData(res, await pricing.updatePromotion(id(req), validate(promotionInputSchema, req.body), actor(req, res)))) satisfies RequestHandler,

    delivery: (async (_req, res) => sendData(res, await pricing.deliverySetup())) satisfies RequestHandler,
    createArea: (async (req, res) => sendData(res, await pricing.createArea(validate(serviceAreaInputSchema, req.body), actor(req, res)), 201)) satisfies RequestHandler,
    updateArea: (async (req, res) => sendData(res, await pricing.updateArea(id(req), validate(serviceAreaInputSchema, req.body), actor(req, res)))) satisfies RequestHandler,
    removeArea: (async (req, res) => {
      await pricing.removeArea(id(req), actor(req, res));
      sendNothing(res);
    }) satisfies RequestHandler,
    saveRules: (async (req, res) => sendData(res, await pricing.saveRules(validate(deliveryRulesInputSchema, req.body), actor(req, res)))) satisfies RequestHandler,
  };
}
