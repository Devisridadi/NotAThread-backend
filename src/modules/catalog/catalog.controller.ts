/** Reads the request with the contracts schema, calls a service, shapes the answer. No rules here. */
import {
  adminProductQuerySchema,
  collectionInputSchema,
  featureSchema,
  productInputSchema,
  productQuerySchema,
  reorderSchema,
  subcategoryInputSchema,
} from '@nat/contracts/catalog';
import { acceptingSchema } from '@nat/contracts/inventory';
import type { RequestHandler, Request, Response } from 'express';
import type { Auth } from '../../core/auth/auth';
import { notFound } from '../../core/errors/app-error';
import { sendData, sendNothing } from '../../core/http/respond';
import { validate } from '../../core/validation/validate';
import type { Actor, createCatalogAdmin } from './catalog.admin';
import type { CatalogService } from './catalog.service';

interface Deps {
  auth: Auth;
  catalog: CatalogService;
  admin: ReturnType<typeof createCatalogAdmin>;
}

const pagination = (page: number, pageSize: number, totalItems: number) => ({
  page,
  pageSize,
  totalItems,
  totalPages: Math.max(1, Math.ceil(totalItems / pageSize)),
});

export type CatalogController = ReturnType<typeof createCatalogController>;

export function createCatalogController({ auth, catalog, admin }: Deps) {
  const actor = (req: Request, res: Response): Actor => ({
    userId: auth.current(res).userId,
    context: auth.context(req, res),
  });
  const param = (req: Request) => String(req.params.id ?? '');
  const list = (res: Response, data: unknown[], page: number, pageSize: number, total: number) =>
    res.json({ data, meta: { requestId: res.locals.requestId as string, pagination: pagination(page, pageSize, total) } });

  return {
    collections: (async (_req, res) => sendData(res, await catalog.collections())) satisfies RequestHandler,

    collection: (async (req, res) => {
      const found = await catalog.collection(String(req.params.slug ?? ''));
      if (!found) throw notFound('That collection was not found.');
      sendData(res, found);
    }) satisfies RequestHandler,

    products: (async (req, res) => {
      const query = validate(productQuerySchema, req.query);
      const { items, total, facets } = await catalog.listProducts(query);
      res.json({
        data: { items, facets },
        meta: { requestId: res.locals.requestId as string, pagination: pagination(query.page, query.pageSize, total) },
      });
    }) satisfies RequestHandler,

    product: (async (req, res) => {
      const found = await catalog.productDetail(String(req.params.slug ?? ''));
      if (!found) throw notFound('That product was not found.');
      sendData(res, found);
    }) satisfies RequestHandler,

    /* Admin */

    adminCollections: (async (_req, res) => sendData(res, await admin.listCollections())) satisfies RequestHandler,
    createCollection: (async (req, res) =>
      sendData(res, await admin.createCollection(validate(collectionInputSchema, req.body), actor(req, res)), 201)) satisfies RequestHandler,
    updateCollection: (async (req, res) =>
      sendData(res, await admin.updateCollection(param(req), validate(collectionInputSchema, req.body), actor(req, res)))) satisfies RequestHandler,
    reorderCollections: (async (req, res) => {
      await admin.reorderCollections(validate(reorderSchema, req.body).ids, actor(req, res));
      sendNothing(res);
    }) satisfies RequestHandler,

    adminSubcategories: (async (_req, res) => sendData(res, await admin.listSubcategories())) satisfies RequestHandler,
    createSubcategory: (async (req, res) =>
      sendData(res, await admin.createSubcategory(validate(subcategoryInputSchema, req.body), actor(req, res)), 201)) satisfies RequestHandler,
    updateSubcategory: (async (req, res) =>
      sendData(res, await admin.updateSubcategory(param(req), validate(subcategoryInputSchema, req.body), actor(req, res)))) satisfies RequestHandler,
    reorderSubcategories: (async (req, res) => {
      await admin.reorderSubcategories(validate(reorderSchema, req.body).ids, actor(req, res));
      sendNothing(res);
    }) satisfies RequestHandler,

    adminProducts: (async (req, res) => {
      const query = validate(adminProductQuerySchema, req.query);
      const { items, total } = await admin.listProducts(query);
      list(res, items, query.page, query.pageSize, total);
    }) satisfies RequestHandler,
    adminProduct: (async (req, res) => sendData(res, await admin.getProduct(param(req)))) satisfies RequestHandler,
    createProduct: (async (req, res) =>
      sendData(res, await admin.createProduct(validate(productInputSchema, req.body), actor(req, res)), 201)) satisfies RequestHandler,
    updateProduct: (async (req, res) =>
      sendData(res, await admin.updateProduct(param(req), validate(productInputSchema, req.body), actor(req, res)))) satisfies RequestHandler,
    setStatus:
      (to: 'published' | 'draft' | 'archived'): RequestHandler =>
      async (req, res) =>
        sendData(res, await admin.setStatus(param(req), to, actor(req, res))),
    accepting: (async (req, res) =>
      sendData(res, await admin.setAccepting(param(req), validate(acceptingSchema, req.body).accepting, actor(req, res)))) satisfies RequestHandler,
    feature: (async (req, res) =>
      sendData(res, await admin.setFeatured(param(req), validate(featureSchema, req.body).featured, actor(req, res)))) satisfies RequestHandler,
  };
}
