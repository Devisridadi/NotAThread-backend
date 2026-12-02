/** Custom and bulk requests, as the customer uses them. */
import { createHash } from 'node:crypto';
import type { acceptQuotationSchema, CustomOrderListItem, CustomRequestDetail, requestMessageSchema, submitRequestSchema } from '@nat/contracts/requests';
import { WITHDRAWABLE_STATUSES } from '@nat/contracts/requests';
import type { z } from 'zod';
import type { RequestContext } from '../../core/audit/audit';
import { AppError, invalid, notFound } from '../../core/errors/app-error';
import * as idempotency from '../../core/idempotency/idempotency';
import { indiaDate, rupees, type LoadedRequest, type RequestsContext, type RequestsDeps } from './requests.context';
import { toCustomOrder, toQuotation } from './requests.mapper';
import * as repository from './requests.repository';

const SUBMIT_ROUTE = 'POST /custom-orders';
const KEY_PATTERN = /^[A-Za-z0-9_-]{8,100}$/;

const notThere = () => notFound('That request was not found.');
const expired = () => new AppError(409, 'QUOTATION_EXPIRED', 'This quotation has expired. Send us a message and we will prepare a new one.');
const closed = (message: string) => new AppError(409, 'INVALID_STATE_TRANSITION', message);

export type RequestsService = ReturnType<typeof createRequestsService>;

export function createRequestsService(deps: RequestsDeps, shared: RequestsContext) {
  const { database, audit, identity } = deps;

  /** Drafts are never shown to a customer. */
  const visible = (found: LoadedRequest) => found.quotations.filter((item) => item.status !== 'draft' && item.sentAt);

  const toRequest = (found: LoadedRequest) =>
    toCustomOrder(found.row, { attachments: found.attachments, latest: visible(found)[0] ?? null, orderId: found.order?.id ?? null });

  const toListItem = (found: LoadedRequest): CustomOrderListItem => ({ ...toRequest(found), orderStatus: found.order?.status ?? null });

  async function view(row: repository.RequestRow): Promise<CustomRequestDetail> {
    const found = (await shared.load([row]))[0]!;
    return {
      request: toRequest(found),
      quotations: visible(found).map(toQuotation),
      messages: found.messages.map((message) => ({
        id: message.row.id,
        authorRole: message.row.authorRole,
        body: message.row.body,
        attachments: message.attachments,
        createdAt: message.row.createdAt.toISOString(),
      })),
      order: found.order ? await deps.orders.customDetail(row.id) : null,
      collectionName: found.collectionName,
      productName: found.productName,
      canWithdraw: WITHDRAWABLE_STATUSES.includes(row.status),
    };
  }

  async function owned(userId: string, ref: string) {
    const row = await repository.findRequest(database.db, repository.ownedByRef(userId, ref));
    if (!row) throw notThere();
    return row;
  }

  const reread = async (userId: string, ref: string) => view(await owned(userId, ref));
  const person = async (userId: string) => (await identity.people([userId])).get(userId);

  return {
    async submit(
      userId: string,
      input: z.output<typeof submitRequestSchema>,
      key: string | undefined,
      context: RequestContext,
    ): Promise<{ status: number; body: CustomRequestDetail }> {
      if (!key || !KEY_PATTERN.test(key)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'The Idempotency-Key header is missing or not valid.', [{ field: 'Idempotency-Key', issue: 'required' }]);
      }
      const requestHash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
      const claim = { userId, route: SUBMIT_ROUTE, key, requestHash };
      const mismatch = () => new AppError(409, 'IDEMPOTENCY_CONFLICT', 'This request key was already used for a different request.');
      const earlier = await idempotency.peek(database.db, claim);
      if (earlier.state === 'mismatch') throw mismatch();
      if (earlier.state === 'replay') return { status: earlier.status, body: await reread(userId, (earlier.body as { ref: string }).ref) };

      if (input.neededByDate && input.neededByDate < indiaDate(new Date())) {
        throw invalid('Choose a date from today onwards.', [{ field: 'neededByDate', issue: 'Choose a date from today onwards.' }]);
      }
      // Everything read from other modules happens before the transaction.
      const product = input.productId ? (await deps.catalog.productNames([input.productId])).get(input.productId) : undefined;
      if (input.productId && !product?.public) throw invalid('That product is not available.', [{ field: 'productId', issue: 'That product is not available.' }]);
      if (input.collectionId && !(await deps.catalog.collectionNames([input.collectionId])).get(input.collectionId)?.visible) {
        throw invalid('That collection is not available.', [{ field: 'collectionId', issue: 'That collection is not available.' }]);
      }
      const [who, shop] = await Promise.all([person(userId), shared.shopAddress()]);

      const result = await database.withTx(async (tx) => {
        const claimed = await idempotency.claim(tx.db, claim);
        if (claimed.state === 'mismatch') throw mismatch();
        if (claimed.state === 'replay') return { status: claimed.status, ref: (claimed.body as { ref: string }).ref };

        await deps.files.assertOwnedPrivate(tx, input.attachmentFileIds, userId, 'request');
        const row = await repository.insertRequest(tx.db, {
          kind: input.kind,
          userId,
          productId: input.productId,
          collectionId: input.collectionId ?? product?.collectionId ?? null,
          description: input.description,
          quantity: input.quantity,
          requestedSize: input.requestedSize,
          preferredColours: input.preferredColours,
          designPreferences: input.designPreferences,
          namesOrMessages: input.namesOrMessages,
          neededByDate: input.neededByDate,
          contactPhoneE164: input.contactPhone,
        });
        await repository.insertAttachments(tx.db, row.id, input.attachmentFileIds);
        await repository.insertEvent(tx.db, { requestId: row.id, actorUserId: userId, actorRole: 'customer', title: 'Request submitted by the customer' });
        await audit.record(tx, { actorUserId: userId, actorRole: 'customer', action: 'request.submitted', entityType: 'request', entityId: row.id, after: { ref: row.ref, kind: row.kind, photos: input.attachmentFileIds.length } }, context);
        await shared.tellCustomer(tx, row, who, {
          type: 'request_received',
          title: 'We have your request',
          body: `Request ${row.ref} was sent. We will reply with a quotation.`,
          email: { template: 'request_received', lines: [`Thank you. We have received your ${row.kind} request ${row.ref}.`, 'We will review it and reply with a quotation.'] },
        });
        await shared.tellShop(tx, row, shop, 'request_received_admin', 'New request', [`A new ${row.kind} request from ${who?.name ?? 'a customer'}, quantity ${row.quantity}.`]);
        await idempotency.finish(tx.db, { userId, route: SUBMIT_ROUTE, key, status: 201, body: { ref: row.ref } });
        return { status: 201, ref: row.ref };
      });
      return { status: result.status, body: await reread(userId, result.ref) };
    },

    async list(userId: string, page: number, pageSize: number): Promise<{ items: CustomOrderListItem[]; total: number }> {
      let found = await repository.listForUser(database.db, userId, page, pageSize);
      if ((await shared.expireDue(found.rows.map((row) => row.id))) > 0) found = await repository.listForUser(database.db, userId, page, pageSize);
      return { items: (await shared.load(found.rows)).map(toListItem), total: found.total };
    },

    /** Another customer's request answers "not found", like one that does not exist. */
    async get(userId: string, ref: string): Promise<CustomRequestDetail> {
      const row = await owned(userId, ref);
      return (await shared.expireDue([row.id])) > 0 ? reread(userId, ref) : view(row);
    },

    async message(userId: string, ref: string, input: z.output<typeof requestMessageSchema>, context: RequestContext): Promise<CustomRequestDetail> {
      const [who, shop] = await Promise.all([person(userId), shared.shopAddress()]);
      await database.withTx(async (tx) => {
        const row = await repository.lockRequest(tx.db, repository.ownedByRef(userId, ref));
        if (!row) throw notThere();
        if (row.status === 'withdrawn') throw closed('This request was withdrawn, so no more messages can be added.');
        await deps.files.assertOwnedPrivate(tx, input.attachmentFileIds, userId, 'request');
        const message = await repository.insertMessage(tx.db, { requestId: row.id, authorUserId: userId, authorRole: 'customer', body: input.body, attachmentFileIds: input.attachmentFileIds });
        await audit.record(tx, { actorUserId: userId, actorRole: 'customer', action: 'request.message_sent', entityType: 'request', entityId: row.id, after: { messageId: message.id } }, context);
        // The words stay on the site: the email only says there is something to read.
        await shared.tellShop(tx, row, shop, 'request_message_admin', 'New message', [`${who?.name ?? 'A customer'} sent a message about request ${row.ref}.`]);
      });
      return reread(userId, ref);
    },

    /** Before acceptance only (D15). An open offer closes with it. */
    async withdraw(userId: string, ref: string, reason: string | null, context: RequestContext): Promise<CustomRequestDetail> {
      const [who, shop] = await Promise.all([person(userId), shared.shopAddress()]);
      await database.withTx(async (tx) => {
        const row = await repository.lockRequest(tx.db, repository.ownedByRef(userId, ref));
        if (!row) throw notThere();
        if (!WITHDRAWABLE_STATUSES.includes(row.status)) {
          throw new AppError(409, 'CANCELLATION_NOT_ALLOWED', row.status === 'accepted' ? 'You have accepted the quotation, so only we can cancel it now. Please contact us.' : 'This request is already closed.');
        }
        await repository.supersedeSent(tx.db, row.id);
        await repository.updateRequest(tx.db, row.id, { status: 'withdrawn' });
        await repository.insertEvent(tx.db, { requestId: row.id, actorUserId: userId, actorRole: 'customer', title: 'Withdrawn by the customer', detail: reason });
        await audit.record(tx, { actorUserId: userId, actorRole: 'customer', action: 'request.withdrawn', entityType: 'request', entityId: row.id, before: { status: row.status }, after: { status: 'withdrawn' }, reason: reason ?? undefined }, context);
        await shared.tellShop(tx, row, shop, 'quotation_response_admin', 'Request withdrawn', [`${who?.name ?? 'A customer'} withdrew request ${row.ref}.`]);
      });
      return reread(userId, ref);
    },

    /**
     * Accepting (D8): the offer, the request and the new custom order change in one transaction, and the
     * order keeps the request's number (D23). Two tries at once end in one order.
     */
    async accept(userId: string, ref: string, version: number, input: z.output<typeof acceptQuotationSchema>, context: RequestContext): Promise<CustomRequestDetail> {
      const first = await owned(userId, ref);
      await shared.expireDue([first.id]);
      const [address, who, shop] = await Promise.all([identity.address(userId, input.addressId), person(userId), shared.shopAddress()]);
      if (!address) throw notFound('That address was not found.');
      const loaded = (await shared.load([first]))[0]!;
      const subject = loaded.productName ?? loaded.collectionName;

      await database.withTx(async (tx) => {
        const row = await repository.lockRequest(tx.db, repository.ownedByRef(userId, ref));
        if (!row) throw notThere();
        const quotation = await repository.lockQuotation(tx.db, row.id, version);
        if (!quotation || !quotation.sentAt) throw notFound('That quotation was not found.');
        if (quotation.status === 'accepted') throw closed('You have already accepted this quotation.');
        const now = new Date();
        if (quotation.status === 'expired' || (quotation.status === 'sent' && (!quotation.validUntil || quotation.validUntil <= now))) throw expired();
        if (quotation.status === 'superseded') throw closed('This quotation was replaced. Look at the newest version.');
        if (quotation.status !== 'sent' || row.status !== 'quoted') throw closed('This quotation can no longer be accepted.');

        await repository.updateQuotation(tx.db, quotation.id, { status: 'accepted', respondedAt: now, respondedByUserId: userId });
        await repository.updateRequest(tx.db, row.id, { status: 'accepted' });
        const order = await deps.orders.createFromQuotation(tx, {
          userId,
          ref: row.ref,
          requestId: row.id,
          quotationId: quotation.id,
          itemName: `${row.kind === 'bulk' ? 'Bulk' : 'Custom'} order${subject ? `: ${subject}` : ''}`,
          itemDetail: [`Quantity ${row.quantity}`, row.requestedSize, `quotation version ${quotation.version}`].filter(Boolean).join(', '),
          amountPaise: quotation.amountPaise,
          discountPaise: quotation.discountPaise,
          address: {
            recipientName: address.recipientName,
            phoneE164: address.phoneE164,
            line1: address.line1,
            line2: address.line2,
            landmark: address.landmark,
            city: address.city,
            state: address.state,
            pinCode: address.pinCode,
            countryCode: address.countryCode,
          },
        });
        await repository.insertEvent(tx.db, { requestId: row.id, actorUserId: userId, actorRole: 'customer', title: `Quotation version ${version} accepted`, detail: `Order ${order.ref} created` });
        await audit.record(tx, { actorUserId: userId, actorRole: 'customer', action: 'quotation.accepted', entityType: 'request', entityId: row.id, after: { version, orderId: order.id, totalPaise: order.totalPaise } }, context);
        await shared.tellCustomer(tx, row, who, {
          type: 'order_status',
          title: 'Your custom order is placed',
          body: `You accepted the quotation. Order ${order.ref} is placed.`,
          email: { template: 'order_status', lines: [`Thank you. You accepted our quotation of ${rupees(order.totalPaise)}, and order ${order.ref} is placed.`, 'Open the order to see what to pay. We confirm it after an advance or the full payment.'] },
        });
        await shared.tellShop(tx, row, shop, 'quotation_response_admin', 'Quotation accepted', [`${who?.name ?? 'A customer'} accepted version ${version} (${rupees(order.totalPaise)}) of request ${row.ref}.`]);
      });
      return reread(userId, ref);
    },

    async reject(userId: string, ref: string, version: number, reason: string | null, context: RequestContext): Promise<CustomRequestDetail> {
      const first = await owned(userId, ref);
      await shared.expireDue([first.id]);
      const [who, shop] = await Promise.all([person(userId), shared.shopAddress()]);
      await database.withTx(async (tx) => {
        const row = await repository.lockRequest(tx.db, repository.ownedByRef(userId, ref));
        if (!row) throw notThere();
        const quotation = await repository.lockQuotation(tx.db, row.id, version);
        if (!quotation || !quotation.sentAt) throw notFound('That quotation was not found.');
        if (quotation.status === 'expired') throw expired();
        if (quotation.status !== 'sent' || row.status !== 'quoted') throw closed('This quotation is no longer waiting for an answer.');
        await repository.updateQuotation(tx.db, quotation.id, { status: 'rejected', respondedAt: new Date(), respondedByUserId: userId });
        await repository.updateRequest(tx.db, row.id, { status: 'rejected' });
        await repository.insertEvent(tx.db, { requestId: row.id, actorUserId: userId, actorRole: 'customer', title: `Quotation version ${version} rejected`, detail: reason });
        await audit.record(tx, { actorUserId: userId, actorRole: 'customer', action: 'quotation.rejected', entityType: 'request', entityId: row.id, after: { version }, reason: reason ?? undefined }, context);
        await shared.tellShop(tx, row, shop, 'quotation_response_admin', 'Quotation rejected', [`${who?.name ?? 'A customer'} rejected version ${version} of request ${row.ref}.${reason ? ` Reason: ${reason}` : ''}`]);
      });
      return reread(userId, ref);
    },
  };
}
