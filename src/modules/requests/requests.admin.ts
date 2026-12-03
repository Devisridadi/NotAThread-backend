/** What the admin does with requests: review, quotations, messages and private notes. */
import type { AdminRequest, adminRequestQuerySchema, adminRequestStatusSchema, quotationSchema, requestMessageSchema } from '@nat/contracts/requests';
import { ADMIN_REQUEST_MOVES, QUOTABLE_STATUSES } from '@nat/contracts/requests';
import type { z } from 'zod';
import type { RequestContext } from '../../core/audit/audit';
import type { Tx } from '../../core/db/database';
import { AppError, conflict, invalid, notFound } from '../../core/errors/app-error';
import type { PersonSummary } from '../../core/ports/identity.port';
import { longDate, rupees, type RequestsContext, type RequestsDeps } from './requests.context';
import { toCustomOrder, toQuotation } from './requests.mapper';
import * as repository from './requests.repository';

export interface Actor {
  userId: string;
  context: RequestContext;
}

const closed = (message: string) => new AppError(409, 'INVALID_STATE_TRANSITION', message);
const words = (status: string) => status.replaceAll('_', ' ');

export function createRequestsAdmin(deps: RequestsDeps, shared: RequestsContext) {
  const { database, audit, identity } = deps;

  async function views(rows: repository.RequestRow[]): Promise<AdminRequest[]> {
    const loaded = await shared.load(rows);
    const ids = rows.map((row) => row.id);
    const [notes, events, people] = await Promise.all([
      repository.notesOf(database.db, ids),
      repository.eventsOf(database.db, ids),
      identity.people(rows.map((row) => row.userId)),
    ]);
    return loaded.map((found) => {
      const { row } = found;
      const person = people.get(row.userId);
      return {
        ...toCustomOrder(row, { attachments: found.attachments, latest: found.quotations[0] ?? null, orderId: found.order?.id ?? null }),
        customer: { id: row.userId, name: person?.name ?? 'Unknown customer', email: person?.email ?? null, phoneE164: person?.mobileE164 ?? null },
        contactPhoneE164: row.contactPhoneE164,
        collectionName: found.collectionName,
        productName: found.productName,
        quotations: found.quotations.map(toQuotation),
        messages: found.messages.map((message) => ({
          id: message.row.id,
          at: message.row.createdAt.toISOString(),
          from: message.row.authorRole,
          body: message.row.body,
          attachments: message.attachments,
        })),
        notes: notes.filter((item) => item.requestId === row.id).map((item) => ({ id: item.id, at: item.createdAt.toISOString(), body: item.body })),
        events: events.filter((item) => item.requestId === row.id).map((item) => ({ id: item.id, at: item.createdAt.toISOString(), title: item.title, detail: item.detail })),
        orderRef: found.order?.ref ?? null,
      };
    });
  }

  async function find(idOrRef: string) {
    const row = await repository.findRequest(database.db, repository.byIdOrRef(idOrRef));
    if (!row) throw notFound('That request was not found.');
    return row;
  }
  const lock = async (tx: Tx, id: string) => {
    const row = await repository.lockRequest(tx.db, repository.byIdOrRef(id));
    if (!row) throw notFound('That request was not found.');
    return row;
  };
  const reread = async (id: string) => (await views([await find(id)]))[0]!;

  /** The request and its customer, with overdue offers already closed. */
  async function ready(idOrRef: string) {
    const row = await find(idOrRef);
    await shared.expireDue([row.id]);
    return { id: row.id, person: (await identity.people([row.userId])).get(row.userId) };
  }

  const future = (validUntil: Date | null) => {
    if (!validUntil || validUntil <= new Date()) {
      throw invalid('Choose a "valid until" date after today.', [{ field: 'validUntil', issue: 'Choose a "valid until" date after today.' }]);
    }
  };

  const quotable = (row: repository.RequestRow) => {
    if (!QUOTABLE_STATUSES.includes(row.status)) throw closed(`A request that is ${words(row.status)} cannot be quoted.`);
  };

  /** Locks the offer by sending it: earlier open offers are replaced (D8). */
  async function sendInside(tx: Tx, row: repository.RequestRow, quotation: repository.QuotationRow, actor: Actor, person: PersonSummary | undefined) {
    future(quotation.validUntil);
    await repository.supersedeSent(tx.db, row.id, quotation.id);
    await repository.updateQuotation(tx.db, quotation.id, { status: 'sent', sentAt: new Date() });
    if (row.status === 'rejected' || row.status === 'expired') {
      await repository.insertEvent(tx.db, { requestId: row.id, actorUserId: actor.userId, actorRole: 'admin', title: 'Request reopened' });
    }
    await repository.updateRequest(tx.db, row.id, { status: 'quoted' });
    const total = quotation.amountPaise - quotation.discountPaise;
    await repository.insertEvent(tx.db, { requestId: row.id, actorUserId: actor.userId, actorRole: 'admin', title: `Quotation version ${quotation.version} sent`, detail: `${rupees(total)} to pay` });
    await audit.record(tx, { actorUserId: actor.userId, actorRole: 'admin', action: 'quotation.sent', entityType: 'request', entityId: row.id, after: { version: quotation.version, totalPaise: total, validUntil: quotation.validUntil!.toISOString() } }, actor.context);
    await shared.tellCustomer(tx, row, person, {
      type: 'quotation_sent',
      title: 'Your quotation is ready',
      body: `A quotation for request ${row.ref} is waiting for your reply.`,
      email: { template: 'quotation_sent', lines: [`Our quotation for request ${row.ref} is ${rupees(total)}.`, `It is valid until ${longDate(quotation.validUntil!)}. Please accept or reject it on the request page.`] },
    });
  }

  return {
    async list(query: z.output<typeof adminRequestQuerySchema>): Promise<{ items: AdminRequest[]; total: number }> {
      await shared.expireDue();
      const userIds = query.q ? await identity.searchPeople(query.q) : [];
      const { rows, total } = await repository.listForAdmin(database.db, { kind: query.kind, status: query.status, customer: query.customer, from: query.from, to: query.to, q: query.q, userIds }, query.page, query.pageSize);
      return { items: await views(rows), total };
    },

    async get(idOrRef: string): Promise<AdminRequest> {
      const { id } = await ready(idOrRef);
      return reread(id);
    },

    /** Start a review, decline, take back an open offer, or reopen a closed request. */
    async changeStatus(idOrRef: string, input: z.output<typeof adminRequestStatusSchema>, actor: Actor): Promise<AdminRequest> {
      const { id, person } = await ready(idOrRef);
      await database.withTx(async (tx) => {
        const row = await lock(tx, id);
        if (!ADMIN_REQUEST_MOVES[row.status].includes(input.toStatus)) throw closed(`A request that is ${words(row.status)} cannot move to ${words(input.toStatus)}.`);
        const takenBack = row.status === 'quoted';
        await repository.supersedeSent(tx.db, row.id);
        await repository.updateRequest(tx.db, row.id, { status: input.toStatus });
        const title =
          input.toStatus === 'rejected' ? 'Declined by admin' : takenBack ? 'Quotation taken back' : row.status === 'submitted' ? 'Marked as being reviewed' : 'Request reopened';
        await repository.insertEvent(tx.db, { requestId: row.id, actorUserId: actor.userId, actorRole: 'admin', title, detail: input.reason });
        await audit.record(tx, { actorUserId: actor.userId, actorRole: 'admin', action: 'request.status_changed', entityType: 'request', entityId: row.id, before: { status: row.status }, after: { status: input.toStatus }, reason: input.reason ?? undefined }, actor.context);
        if (input.toStatus === 'rejected') {
          await repository.insertMessage(tx.db, { requestId: row.id, authorUserId: actor.userId, authorRole: 'admin', body: input.reason! });
          await shared.tellCustomer(tx, row, person, {
            type: 'request_status',
            title: 'We cannot take this request',
            body: `Request ${row.ref} was declined. See our message.`,
            email: { template: 'request_message', lines: [`We are sorry, we cannot take your request ${row.ref}.`, `Reason: ${input.reason}`] },
          });
          return;
        }
        await shared.tellCustomer(tx, row, person, {
          type: 'request_status',
          title: takenBack ? 'We are revising your quotation' : 'We are reviewing your request',
          body: takenBack ? `The earlier quotation for ${row.ref} was taken back. A new one will follow.` : `Request ${row.ref} is being reviewed.`,
          email: takenBack ? { template: 'request_message', lines: [`We have taken back the quotation for request ${row.ref} to revise it. We will send a new one.`] } : undefined,
        });
      });
      return reread(id);
    },

    /** A new draft version. Only one draft at a time. */
    async createQuotation(idOrRef: string, input: z.output<typeof quotationSchema>, actor: Actor): Promise<AdminRequest> {
      const { id } = await ready(idOrRef);
      const validUntil = new Date(input.validUntil);
      future(validUntil);
      await database.withTx(async (tx) => {
        const row = await lock(tx, id);
        quotable(row);
        const versions = await repository.quotationsOf(tx.db, [row.id]);
        if (versions.some((item) => item.status === 'draft')) throw conflict('There is already a draft quotation. Edit it instead.');
        const quotation = await repository.insertQuotation(tx.db, {
          requestId: row.id,
          version: (versions[0]?.version ?? 0) + 1,
          amountPaise: input.amountPaise,
          discountPaise: input.discountPaise,
          description: input.description,
          customerNote: input.customerNote,
          validUntil,
          createdByAdminId: actor.userId,
        });
        await audit.record(tx, { actorUserId: actor.userId, actorRole: 'admin', action: 'quotation.drafted', entityType: 'request', entityId: row.id, after: { version: quotation.version, amountPaise: quotation.amountPaise, discountPaise: quotation.discountPaise } }, actor.context);
      });
      return reread(id);
    },

    async updateQuotation(idOrRef: string, version: number, input: z.output<typeof quotationSchema>, actor: Actor): Promise<AdminRequest> {
      const { id } = await ready(idOrRef);
      const validUntil = new Date(input.validUntil);
      future(validUntil);
      await database.withTx(async (tx) => {
        const row = await lock(tx, id);
        quotable(row);
        const quotation = await repository.lockQuotation(tx.db, row.id, version);
        if (!quotation) throw notFound('That quotation was not found.');
        if (quotation.status !== 'draft') throw conflict('A quotation that was sent cannot be changed. Make a new version.');
        await repository.updateQuotation(tx.db, quotation.id, { amountPaise: input.amountPaise, discountPaise: input.discountPaise, description: input.description, customerNote: input.customerNote, validUntil });
        await audit.record(tx, { actorUserId: actor.userId, actorRole: 'admin', action: 'quotation.draft_changed', entityType: 'request', entityId: row.id, before: { amountPaise: quotation.amountPaise, discountPaise: quotation.discountPaise }, after: { version, amountPaise: input.amountPaise, discountPaise: input.discountPaise } }, actor.context);
      });
      return reread(id);
    },

    async sendQuotation(idOrRef: string, version: number, actor: Actor): Promise<AdminRequest> {
      const { id, person } = await ready(idOrRef);
      await database.withTx(async (tx) => {
        const row = await lock(tx, id);
        quotable(row);
        const quotation = await repository.lockQuotation(tx.db, row.id, version);
        if (!quotation) throw notFound('That quotation was not found.');
        if (quotation.status !== 'draft') throw conflict('That version was already sent.');
        await sendInside(tx, row, quotation, actor, person);
      });
      return reread(id);
    },

    async message(idOrRef: string, input: z.output<typeof requestMessageSchema>, actor: Actor): Promise<AdminRequest> {
      const { id, person } = await ready(idOrRef);
      if (input.attachmentFileIds.length > 0) throw invalid('Photos can be added by the customer only.');
      await database.withTx(async (tx) => {
        const row = await lock(tx, id);
        if (row.status === 'withdrawn') throw closed('The customer withdrew this request.');
        const message = await repository.insertMessage(tx.db, { requestId: row.id, authorUserId: actor.userId, authorRole: 'admin', body: input.body });
        await audit.record(tx, { actorUserId: actor.userId, actorRole: 'admin', action: 'request.message_sent', entityType: 'request', entityId: row.id, after: { messageId: message.id } }, actor.context);
        await shared.tellCustomer(tx, row, person, {
          type: 'request_message',
          title: 'You have a new message',
          body: `We replied about request ${row.ref}.`,
          email: { template: 'request_message', lines: [`We sent you a message about request ${row.ref}. Read and answer it on the request page.`] },
        });
      });
      return reread(id);
    },

    async addNote(idOrRef: string, body: string, actor: Actor): Promise<AdminRequest> {
      const { id } = await ready(idOrRef);
      await database.withTx(async (tx) => {
        const row = await lock(tx, id);
        const note = await repository.insertNote(tx.db, { requestId: row.id, authorUserId: actor.userId, body });
        await audit.record(tx, { actorUserId: actor.userId, actorRole: 'admin', action: 'request.note_added', entityType: 'request', entityId: row.id, after: { noteId: note.id } }, actor.context);
      });
      return reread(id);
    },
  };
}
