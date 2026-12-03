/** What the customer's and the admin's sides of a request share: reading, history, notices and expiry. */
import type { FileRef } from '@nat/contracts/entities';
import { routes } from '@nat/contracts/routes';
import type { Audit } from '../../core/audit/audit';
import type { Database, Tx } from '../../core/db/database';
import type { AlertsPort } from '../../core/ports/alerts.port';
import type { CatalogPort } from '../../core/ports/catalog.port';
import type { FilesPort } from '../../core/ports/files.port';
import type { IdentityPort, PersonSummary } from '../../core/ports/identity.port';
import type { NoticeTemplate, NotificationsPort } from '../../core/ports/notifications.port';
import type { OrdersPort } from '../../core/ports/orders.port';
import * as repository from './requests.repository';

export interface RequestsDeps {
  database: Database;
  audit: Audit;
  catalog: CatalogPort;
  files: FilesPort;
  identity: Pick<IdentityPort, 'people' | 'searchPeople' | 'address'>;
  orders: OrdersPort;
  notifications: NotificationsPort;
  alerts: AlertsPort;
  appBaseUrl: string;
  adminBaseUrl: string;
}

export const rupees = (paise: number) => `Rs. ${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
export const indiaDate = (date: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(date);
export const longDate = (date: Date) =>
  new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(date);

export type RequestsContext = ReturnType<typeof createRequestsContext>;

export function createRequestsContext(deps: RequestsDeps) {
  const { database, audit, notifications } = deps;

  /** Everything about some requests, from a handful of queries. Pictures get short-lived addresses. */
  async function load(rows: repository.RequestRow[]) {
    const db = database.db;
    const ids = rows.map((row) => row.id);
    const [attachments, quotations, messages] = await Promise.all([
      repository.attachmentsOf(db, ids),
      repository.quotationsOf(db, ids),
      repository.messagesOf(db, ids),
    ]);
    const [names, collections, orders, files] = await Promise.all([
      deps.catalog.productNames(rows.flatMap((row) => (row.productId ? [row.productId] : []))),
      deps.catalog.collectionNames(rows.flatMap((row) => (row.collectionId ? [row.collectionId] : []))),
      deps.orders.customStatuses(ids),
      deps.files.privateRefs([...attachments.map((item) => item.fileId), ...messages.flatMap((item) => item.attachmentFileIds)]),
    ]);
    const pictures = (fileIds: string[], alt: string): FileRef[] =>
      fileIds.flatMap((fileId) => {
        const file = files.get(fileId);
        return file ? [{ ...file, alt: file.alt ?? alt }] : [];
      });
    return rows.map((row) => ({
      row,
      attachments: pictures(attachments.filter((item) => item.requestId === row.id).map((item) => item.fileId), 'Reference photo'),
      quotations: quotations.filter((item) => item.requestId === row.id),
      messages: messages
        .filter((item) => item.requestId === row.id)
        .map((item) => ({ row: item, attachments: pictures(item.attachmentFileIds, 'Attached photo') })),
      productName: (row.productId ? names.get(row.productId)?.name : null) ?? null,
      collectionName: (row.collectionId ? collections.get(row.collectionId)?.name : null) ?? null,
      order: orders.get(row.id) ?? null,
    }));
  }

  /** Where the customer sees a request. */
  const customerPath = (ref: string) => routes.customOrders.detail(ref);
  const customerUrl = (ref: string) => new URL(customerPath(ref), deps.appBaseUrl).toString();
  const adminUrl = (ref: string) => new URL(`/custom-orders/${ref}`, deps.adminBaseUrl).toString();

  /** Tells the customer, in their list and, when `email` is set, by email. */
  async function tellCustomer(
    tx: Tx,
    row: repository.RequestRow,
    person: PersonSummary | undefined,
    message: { type: string; title: string; body: string; email?: { template: NoticeTemplate; lines: string[] } },
  ) {
    await notifications.notify(tx, { userId: row.userId, type: message.type, title: message.title, body: message.body, linkPath: customerPath(row.ref) });
    if (message.email && person?.email) {
      await notifications.queueEmail(tx, {
        template: message.email.template,
        to: person.email,
        data: { subject: `${message.title}: ${row.ref}`, name: person.name, lines: message.email.lines, linkUrl: customerUrl(row.ref), linkLabel: 'See your request' },
        relatedEntityType: 'request',
        relatedEntityId: row.id,
      });
    }
  }

  /** Tells the shop by email, when that alert is on. `to` is read before the transaction starts. */
  async function tellShop(tx: Tx, row: repository.RequestRow, to: string | undefined, template: NoticeTemplate, subject: string, lines: string[]) {
    if (!to) return;
    await notifications.queueEmail(tx, {
      template,
      to,
      data: { subject: `${subject}: ${row.ref}`, lines, linkUrl: adminUrl(row.ref), linkLabel: 'Open the request' },
      relatedEntityType: 'request',
      relatedEntityId: row.id,
    });
  }

  const shopAddress = () => deps.alerts.adminEmail('newRequest');

  /**
   * Closes offers whose time has passed. The hourly job runs it for every request; reads and answers run
   * it for the requests they are about, so nobody sees or accepts a stale price. Safe to repeat.
   */
  async function expireDue(requestIds?: string[], now = new Date()): Promise<number> {
    const due = await repository.overdueRequestIds(database.db, now, requestIds);
    let closed = 0;
    for (const requestId of [...new Set(due)]) {
      const found = await repository.findRequest(database.db, repository.byIdOrRef(requestId));
      if (!found) continue;
      const person = (await deps.identity.people([found.userId])).get(found.userId);
      closed += await database.withTx(async (tx) => {
        const row = await repository.lockRequest(tx.db, repository.byIdOrRef(requestId));
        if (!row) return 0;
        const quotation = (await repository.quotationsOf(tx.db, [row.id])).find((item) => item.status === 'sent');
        // Checked again with the request held: it may have been answered meanwhile.
        if (!quotation?.validUntil || quotation.validUntil > now) return 0;
        await repository.updateQuotation(tx.db, quotation.id, { status: 'expired' });
        if (row.status === 'quoted') await repository.updateRequest(tx.db, row.id, { status: 'expired' });
        await repository.insertEvent(tx.db, { requestId: row.id, actorRole: 'system', title: `Quotation version ${quotation.version} expired` });
        await audit.record(tx, { actorUserId: null, actorRole: 'system', action: 'quotation.expired', entityType: 'request', entityId: row.id, after: { version: quotation.version } });
        await tellCustomer(tx, row, person, {
          type: 'quotation_expired',
          title: 'Your quotation expired',
          body: `The quotation for request ${row.ref} ran out of time.`,
          email: {
            template: 'quotation_expired',
            lines: [`The quotation for your request ${row.ref} was valid until ${longDate(quotation.validUntil)} and has now expired.`, 'Send us a message if you would like a new one.'],
          },
        });
        return 1;
      });
    }
    return closed;
  }

  return { load, customerUrl, adminUrl, tellCustomer, tellShop, shopAddress, expireDue };
}

export type LoadedRequest = Awaited<ReturnType<RequestsContext['load']>>[number];
