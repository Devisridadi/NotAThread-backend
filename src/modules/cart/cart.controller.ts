import { cartMergeSchema, cartQuantitySchema, cartSetSchema } from '@nat/contracts/cart';
import type { RequestHandler, Response } from 'express';
import type { Auth } from '../../core/auth/auth';
import { sendData } from '../../core/http/respond';
import { validate } from '../../core/validation/validate';
import type { CartService } from './cart.service';

export function createCartController(auth: Auth, cart: CartService) {
  const user = (res: Response) => auth.current(res).userId;
  return {
    view: (async (_req, res) => sendData(res, await cart.view(user(res)))) satisfies RequestHandler,
    add: (async (req, res) => sendData(res, await cart.add(user(res), validate(cartSetSchema, req.body)))) satisfies RequestHandler,
    setQuantity: (async (req, res) =>
      sendData(res, await cart.setQuantity(user(res), String(req.params.id ?? ''), validate(cartQuantitySchema, req.body).quantity))) satisfies RequestHandler,
    remove: (async (req, res) => sendData(res, await cart.remove(user(res), String(req.params.id ?? '')))) satisfies RequestHandler,
    merge: (async (req, res) => sendData(res, await cart.merge(user(res), validate(cartMergeSchema, req.body).items))) satisfies RequestHandler,
    wishlist: (async (_req, res) => sendData(res, await cart.wishlist(user(res)))) satisfies RequestHandler,
    wish: (async (req, res) => sendData(res, await cart.wish(user(res), String(req.params.productId ?? '')))) satisfies RequestHandler,
    unwish: (async (req, res) => sendData(res, await cart.unwish(user(res), String(req.params.productId ?? '')))) satisfies RequestHandler,
  };
}
