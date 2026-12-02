/** The materials register: what is in store, and every purchase, use, loss and correction (PRD 5.11). */
import type { Material, MaterialMove, MaterialRegisterView, materialMoveSchema, materialSchema, materialUpdateSchema } from '@nat/contracts/inventory';
import type { z } from 'zod';
import type { Audit } from '../../core/audit/audit';
import type { Database } from '../../core/db/database';
import { conflict, invalid, notFound } from '../../core/errors/app-error';
import type { OrdersPort } from '../../core/ports/orders.port';
import type { Actor } from './inventory.service';
import * as repository from './materials.repository';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const toMaterial = (row: repository.MaterialRow): Material => ({
  id: row.id,
  name: row.name,
  category: row.category,
  unit: row.unit as Material['unit'],
  onHand: Number(row.quantityOnHand),
  reorderAt: Number(row.lowThreshold),
  costPerUnitPaise: row.costPerUnitPaise,
  supplier: row.supplier,
  isActive: row.isActive,
});

const values = (input: z.output<typeof materialSchema>) => ({
  name: input.name,
  category: input.category,
  unit: input.unit,
  lowThreshold: String(input.reorderAt),
  costPerUnitPaise: input.costPerUnitPaise,
  supplier: input.supplier,
});

export type MaterialsService = ReturnType<typeof createMaterialsService>;

export function createMaterialsService({ database, audit }: { database: Database; audit: Audit }, orders: () => Pick<OrdersPort, 'account' | 'refsById'>) {
  async function register(): Promise<MaterialRegisterView> {
    const [materials, moves] = await Promise.all([repository.listMaterials(database.db), repository.recentMoves(database.db, 200)]);
    const refs = await orders().refsById(moves.flatMap((move) => (move.orderId ? [move.orderId] : [])));
    return {
      materials: materials.map(toMaterial),
      moves: moves.map(
        (move): MaterialMove => ({
          id: move.id,
          at: move.createdAt.toISOString(),
          materialId: move.materialId,
          change: Number(move.quantity),
          kind: move.kind,
          note: move.note,
          costPaise: move.costPaise,
          orderRef: (move.orderId ? refs.get(move.orderId) : null) ?? null,
        }),
      ),
    };
  }

  const known = (id: string) => {
    if (!UUID.test(id)) throw notFound('That material was not found.');
  };

  return {
    register,

    async create(input: z.output<typeof materialSchema>, actor: Actor): Promise<MaterialRegisterView> {
      await database.withTx(async (tx) => {
        const row = await repository.insertMaterial(tx.db, values(input));
        await audit.record(tx, { actorUserId: actor.userId, actorRole: 'admin', action: 'material.created', entityType: 'material', entityId: row.id, after: { name: row.name, unit: row.unit } }, actor.context);
      });
      return register();
    },

    async update(id: string, input: z.output<typeof materialUpdateSchema>, actor: Actor): Promise<MaterialRegisterView> {
      known(id);
      await database.withTx(async (tx) => {
        const before = await repository.lockMaterial(tx.db, id);
        if (!before) throw notFound('That material was not found.');
        if (before.unit !== input.unit && Number(before.quantityOnHand) !== 0) throw conflict('The unit can change only while nothing is in store.');
        const after = await repository.updateMaterial(tx.db, id, { ...values(input), isActive: input.isActive });
        await audit.record(
          tx,
          { actorUserId: actor.userId, actorRole: 'admin', action: 'material.changed', entityType: 'material', entityId: id, before: toMaterial(before), after: toMaterial(after) },
          actor.context,
        );
      });
      return register();
    },

    /** Bought, used, wasted or corrected. The amount in store never goes below zero. */
    async move(id: string, input: z.output<typeof materialMoveSchema>, actor: Actor): Promise<MaterialRegisterView> {
      known(id);
      const order = input.orderRef ? await orders().account(input.orderRef) : null;
      if (input.orderRef && !order) throw invalid('No order has that number.', [{ field: 'orderRef', issue: 'No order has that number.' }]);
      const change = input.kind === 'usage' || input.kind === 'wastage' ? -input.quantity : input.quantity;
      await database.withTx(async (tx) => {
        const before = await repository.lockMaterial(tx.db, id);
        if (!before) throw notFound('That material was not found.');
        const unitCost = input.kind === 'purchase' && input.costPaise ? Math.round(input.costPaise / input.quantity) : undefined;
        const after = await repository.addQuantity(tx.db, id, change.toFixed(3), unitCost);
        if (!after) throw conflict(`Only ${Number(before.quantityOnHand)} ${before.unit} in store.`);
        await repository.insertMove(tx.db, {
          materialId: id,
          kind: input.kind,
          orderId: order?.id ?? null,
          quantity: change.toFixed(3),
          costPaise: input.kind === 'purchase' ? input.costPaise : null,
          note: input.note,
          recordedBy: actor.userId,
        });
        await audit.record(
          tx,
          {
            actorUserId: actor.userId,
            actorRole: 'admin',
            action: `material.${input.kind}`,
            entityType: 'material',
            entityId: id,
            before: { quantityOnHand: Number(before.quantityOnHand) },
            after: { quantityOnHand: Number(after.quantityOnHand) },
            reason: input.note ?? undefined,
          },
          actor.context,
        );
      });
      return register();
    },
  };
}
