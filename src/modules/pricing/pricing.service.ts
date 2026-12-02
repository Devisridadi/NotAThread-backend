import { HOME_COUNTRY } from '@nat/contracts/countries';
import type { AppliedPromotion } from '@nat/contracts/entities';
import {
  DEFAULT_NOT_SERVICEABLE_MESSAGE,
  type AreaCheck,
  type DeliveryRules,
  type Promotion,
  type PromotionInput,
  type ServiceArea,
} from '@nat/contracts/pricing';
import type { z } from 'zod';
import type { deliveryRulesInputSchema, serviceAreaInputSchema } from '@nat/contracts/pricing';
import type { Offer } from '@nat/contracts/content/landing';
import type { Audit, RequestContext } from '../../core/audit/audit';
import { isUniqueViolation, type Database, type Tx } from '../../core/db/database';
import { conflict, invalid, notFound } from '../../core/errors/app-error';
import type { PriceQuote, PriceRequest, PricingPort } from '../../core/ports/pricing.port';
import type { Queue } from '../../core/queue/queue';
import { queueRevalidate } from '../../core/queue/revalidate';
import { getSetting, putSetting } from '../../core/settings/settings';
import { calculatePrice, type PromotionRule } from './pricing.engine';
import * as repository from './pricing.repository';

const MESSAGE_KEY = 'delivery.not_serviceable_message';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const snapshot = (row: object) => JSON.parse(JSON.stringify(row)) as object;

export interface Actor {
  userId: string;
  context: RequestContext;
}

export interface PricingDeps {
  database: Database;
  audit: Audit;
  queue: Queue;
  /** How many orders (not cancelled) a customer has placed; set when the orders module exists. */
  countOrders: (userId: string, tx?: Tx) => Promise<number>;
}

const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

const toRule = (row: repository.PromotionRow, usedTotal: number, usedByUser: number): PromotionRule => ({
  id: row.id,
  name: row.name,
  kind: row.kind,
  code: row.code,
  discountType: row.discountType,
  percentBps: row.percentBps,
  fixedPaise: row.fixedPaise,
  maxDiscountPaise: row.maxDiscountPaise,
  minOrderPaise: row.minOrderPaise ?? 0,
  firstOrderOnly: row.firstOrderOnly,
  collectionIds: ((row.appliesTo as { collectionIds?: string[] } | null)?.collectionIds ?? []),
  stackable: row.stackable,
  startsAt: row.startsAt,
  endsAt: row.endsAt,
  usageLimitTotal: row.usageLimitTotal,
  usageLimitPerUser: row.usageLimitPerUser,
  isActive: row.isActive,
  usedTotal,
  usedByUser,
});

const toPromotion = (row: repository.PromotionRow, used: number): Promotion => ({
  id: row.id,
  name: row.name,
  kind: row.kind,
  code: row.code,
  discountType: row.discountType,
  value: row.discountType === 'percent' ? Math.round((row.percentBps ?? 0) / 100) : row.discountType === 'fixed' ? (row.fixedPaise ?? 0) : 0,
  minOrderPaise: row.minOrderPaise ?? 0,
  maxDiscountPaise: row.maxDiscountPaise,
  startsAt: row.startsAt.toISOString(),
  endsAt: row.endsAt?.toISOString() ?? null,
  usageLimit: row.usageLimitTotal,
  perCustomerLimit: row.usageLimitPerUser,
  usedCount: used,
  isActive: row.isActive,
  stackable: row.stackable,
  showOnLanding: row.showOnLanding,
  showOnHome: row.showOnHome,
  collectionIds: (row.appliesTo as { collectionIds?: string[] } | null)?.collectionIds ?? [],
  isSample: row.isSample,
});

const toArea = (row: repository.ServiceAreaRow): ServiceArea => ({
  id: row.id,
  pinCode: row.pinCode,
  city: row.city,
  chargePaise: row.baseDeliveryChargePaise,
  isActive: row.isActive,
  isSample: row.isSample,
});

function describe(row: repository.PromotionRow): string {
  const value =
    row.discountType === 'percent'
      ? `${Math.round((row.percentBps ?? 0) / 100)}% off${row.maxDiscountPaise ? `, up to ${rupees(row.maxDiscountPaise)}` : ''}`
      : row.discountType === 'fixed'
        ? `${rupees(row.fixedPaise ?? 0)} off`
        : 'Free delivery';
  const min = row.minOrderPaise ? ` on orders of ${rupees(row.minOrderPaise)} or more` : '';
  const scope = ((row.appliesTo as { collectionIds?: string[] } | null)?.collectionIds?.length ?? 0) > 0 ? ' on selected collections' : '';
  const first = row.kind === 'first_order' || row.firstOrderOnly ? ' on your first order' : '';
  return `${value}${first}${min}${scope}.`;
}

export type PricingService = ReturnType<typeof createPricingService>;

export function createPricingService(deps: PricingDeps) {
  const { database, audit, queue } = deps;
  const finish = (tx: Tx) => queueRevalidate(queue, tx, ['offers']);

  async function guarded<T>(work: () => Promise<T>, what: string): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (isUniqueViolation(error)) throw conflict(`${what} is already used. Choose another.`);
      throw error;
    }
  }

  async function notServiceableMessage(db: Tx['db']): Promise<string> {
    return (await getSetting<string>(db, MESSAGE_KEY)) ?? DEFAULT_NOT_SERVICEABLE_MESSAGE;
  }

  async function check(pinCode: string): Promise<AreaCheck> {
    const area = await repository.findAreaByPin(database.db, pinCode);
    if (!area?.isActive) {
      return { pinCode, serviceable: false, city: null, deliveryChargePaise: null, message: await notServiceableMessage(database.db) };
    }
    return { pinCode, serviceable: true, city: area.city, deliveryChargePaise: area.baseDeliveryChargePaise, message: null };
  }

  const port: PricingPort = {
    async price(request: PriceRequest, tx?: Tx): Promise<PriceQuote> {
      const db = tx?.db ?? database.db;
      // Under a transaction the limited offers are held first, so two orders cannot both use the last one.
      if (tx) await repository.lockLimitedPromotions(db);
      // One after another: a transaction has a single connection.
      const rows = await repository.listPromotions(db);
      const totals = await repository.usedTotals(db);
      const mine = await repository.usedByUser(db, request.userId);
      // Only Indian PIN codes have local areas: the same digits abroad are another place.
      const area = request.countryCode === HOME_COUNTRY ? await repository.findAreaByPin(db, request.pinCode) : null;
      const freeAbove = await repository.findFreeAboveRule(db);
      const orderCount = await deps.countOrders(request.userId, tx);
      const rules = rows.map((row) =>
        toRule(row, totals.find((item) => item.promotionId === row.id)?.total ?? 0, mine.find((item) => item.promotionId === row.id)?.total ?? 0),
      );
      const result = calculatePrice({
        lines: request.lines,
        now: new Date(),
        couponCode: request.couponCode ?? null,
        isFirstOrder: orderCount === 0,
        areaChargePaise: area?.isActive ? area.baseDeliveryChargePaise : null,
        freeAbovePaise: freeAbove?.isActive ? (freeAbove.minOrderPaise ?? null) : null,
        deliveryOverridePaise: request.deliveryOverridePaise ?? null,
        promotions: rules,
      });
      return {
        breakdown: result.breakdown,
        serviceable: result.serviceable,
        city: area?.isActive ? area.city : null,
        coupon: result.coupon,
        notServiceableMessage: result.serviceable ? null : await notServiceableMessage(db),
      };
    },

    async redeem(tx: Tx, { orderId, userId, applied }: { orderId: string; userId: string; applied: AppliedPromotion[] }) {
      await repository.insertRedemptions(
        tx.db,
        applied.map((item) => ({ promotionId: item.promotionId, orderId, userId, discountPaise: item.discountPaise })),
      );
    },

    async release(tx: Tx, orderId: string) {
      await repository.deleteRedemptions(tx.db, orderId);
    },

    checkArea: check,

    async isLocal({ countryCode, pinCode }, tx) {
      if (countryCode !== HOME_COUNTRY) return false;
      return (await repository.findAreaByPin(tx?.db ?? database.db, pinCode))?.isActive === true;
    },
  };

  const promotionValues = (input: PromotionInput) => ({
    kind: input.kind,
    code: input.code,
    name: input.name,
    discountType: input.discountType,
    percentBps: input.discountType === 'percent' ? input.value * 100 : null,
    fixedPaise: input.discountType === 'fixed' ? input.value : null,
    maxDiscountPaise: input.discountType === 'percent' ? input.maxDiscountPaise : null,
    minOrderPaise: input.minOrderPaise,
    firstOrderOnly: input.kind === 'first_order',
    appliesTo: input.collectionIds.length > 0 ? { collectionIds: input.collectionIds } : null,
    stackable: input.stackable,
    startsAt: new Date(input.startsAt),
    endsAt: input.endsAt ? new Date(input.endsAt) : null,
    usageLimitTotal: input.usageLimit,
    usageLimitPerUser: input.perCustomerLimit,
    isActive: input.isActive,
    showOnLanding: input.showOnLanding,
    showOnHome: input.showOnHome,
  });

  return {
    port,

    /** Offers an admin chose to show on the landing or customer home page, that are on now. */
    async offers(placement: 'landing' | 'home', ids?: string[]): Promise<Offer[]> {
      const now = new Date();
      const order = (id: string) => ids?.indexOf(id) ?? 0;
      return (await repository.listPromotions(database.db))
        .sort((a, b) => order(a.id) - order(b.id))
        .filter(
          (row) =>
            row.isActive &&
            (ids?.length ? ids.includes(row.id) : placement === 'landing' ? row.showOnLanding : row.showOnHome) &&
            row.startsAt <= now &&
            (!row.endsAt || row.endsAt > now),
        )
        .map((row) => ({ id: row.id, title: row.name, description: describe(row), code: row.code, endsAt: row.endsAt?.toISOString() ?? null }));
    },

    async listPromotions(): Promise<Promotion[]> {
      const [rows, totals] = await Promise.all([repository.listPromotions(database.db), repository.usedTotals(database.db)]);
      return rows.map((row) => toPromotion(row, totals.find((item) => item.promotionId === row.id)?.total ?? 0));
    },

    async createPromotion(input: PromotionInput, actor: Actor): Promise<Promotion> {
      return guarded(
        () =>
          database.withTx(async (tx) => {
            const row = await repository.insertPromotion(tx.db, promotionValues(input));
            await audit.record(
              tx,
              { actorUserId: actor.userId, actorRole: 'admin', action: 'pricing.promotion_created', entityType: 'promotion', entityId: row.id, after: snapshot(row) },
              actor.context,
            );
            await finish(tx);
            return toPromotion(row, 0);
          }),
        'That code',
      );
    },

    async updatePromotion(id: string, input: PromotionInput, actor: Actor): Promise<Promotion> {
      if (!UUID.test(id)) throw notFound('That offer was not found.');
      return guarded(
        () =>
          database.withTx(async (tx) => {
            const before = await repository.lockPromotion(tx.db, id);
            if (!before) throw notFound('That offer was not found.');
            if (before.kind !== input.kind) throw invalid('The kind of an offer cannot change. Make a new offer instead.');
            const row = await repository.updatePromotion(tx.db, id, promotionValues(input));
            await audit.record(
              tx,
              { actorUserId: actor.userId, actorRole: 'admin', action: 'pricing.promotion_updated', entityType: 'promotion', entityId: id, before: snapshot(before), after: snapshot(row) },
              actor.context,
            );
            await finish(tx);
            const used = (await repository.usedTotals(tx.db)).find((item) => item.promotionId === id)?.total ?? 0;
            return toPromotion(row, used);
          }),
        'That code',
      );
    },

    async deliverySetup(): Promise<{ areas: ServiceArea[]; rules: DeliveryRules }> {
      const [areas, rule, message] = await Promise.all([
        repository.listAreas(database.db),
        repository.findFreeAboveRule(database.db),
        notServiceableMessage(database.db),
      ]);
      return {
        areas: areas.map(toArea),
        rules: { freeAbovePaise: rule?.isActive ? (rule.minOrderPaise ?? null) : null, notServiceableMessage: message },
      };
    },

    async createArea(input: z.output<typeof serviceAreaInputSchema>, actor: Actor): Promise<ServiceArea> {
      return guarded(
        () =>
          database.withTx(async (tx) => {
            const row = await repository.insertArea(tx.db, {
              pinCode: input.pinCode,
              city: input.city,
              baseDeliveryChargePaise: input.chargePaise,
              isActive: input.isActive,
            });
            await audit.record(
              tx,
              { actorUserId: actor.userId, actorRole: 'admin', action: 'pricing.area_created', entityType: 'service_area', entityId: row.id, after: snapshot(row) },
              actor.context,
            );
            return toArea(row);
          }),
        'That PIN code',
      );
    },

    async updateArea(id: string, input: z.output<typeof serviceAreaInputSchema>, actor: Actor): Promise<ServiceArea> {
      if (!UUID.test(id)) throw notFound('That PIN code was not found.');
      return guarded(
        () =>
          database.withTx(async (tx) => {
            const before = await repository.lockArea(tx.db, id);
            if (!before) throw notFound('That PIN code was not found.');
            const row = await repository.updateArea(tx.db, id, {
              pinCode: input.pinCode,
              city: input.city,
              baseDeliveryChargePaise: input.chargePaise,
              isActive: input.isActive,
            });
            await audit.record(
              tx,
              { actorUserId: actor.userId, actorRole: 'admin', action: 'pricing.area_updated', entityType: 'service_area', entityId: id, before: snapshot(before), after: snapshot(row) },
              actor.context,
            );
            return toArea(row);
          }),
        'That PIN code',
      );
    },

    /** Removes a PIN code. Orders keep their own copy of the address, so past orders are not affected. */
    async removeArea(id: string, actor: Actor): Promise<void> {
      if (!UUID.test(id)) throw notFound('That PIN code was not found.');
      await database.withTx(async (tx) => {
        const before = await repository.lockArea(tx.db, id);
        if (!before) throw notFound('That PIN code was not found.');
        await repository.deleteArea(tx.db, id);
        await audit.record(
          tx,
          { actorUserId: actor.userId, actorRole: 'admin', action: 'pricing.area_removed', entityType: 'service_area', entityId: id, before: snapshot(before) },
          actor.context,
        );
      });
    },

    async saveRules(input: z.output<typeof deliveryRulesInputSchema>, actor: Actor): Promise<DeliveryRules> {
      await database.withTx(async (tx) => {
        const before = await repository.findFreeAboveRule(tx.db);
        await repository.saveFreeAboveRule(tx.db, input.freeAbovePaise);
        await putSetting(tx.db, MESSAGE_KEY, input.notServiceableMessage);
        await audit.record(
          tx,
          {
            actorUserId: actor.userId,
            actorRole: 'admin',
            action: 'pricing.rules_updated',
            entityType: 'delivery_rules',
            entityId: null,
            before: { freeAbovePaise: before?.isActive ? before.minOrderPaise : null },
            after: { freeAbovePaise: input.freeAbovePaise },
          },
          actor.context,
        );
      });
      return (await this.deliverySetup()).rules;
    },

    checkArea: check,
  };
}
