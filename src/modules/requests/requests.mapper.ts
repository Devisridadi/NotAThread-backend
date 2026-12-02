/** Database rows to the shapes that cross the API. */
import type { CustomOrder, FileRef, QuotationVersion } from '@nat/contracts/entities';
import type { QuotationRow, RequestRow } from './requests.repository';

export const toQuotation = (row: QuotationRow): QuotationVersion => ({
  id: row.id,
  customOrderId: row.requestId,
  version: row.version,
  status: row.status,
  amountPaise: row.amountPaise,
  discountPaise: row.discountPaise,
  description: row.description,
  customerNote: row.customerNote,
  validUntil: row.validUntil?.toISOString() ?? null,
  sentAt: row.sentAt?.toISOString() ?? null,
  respondedAt: row.respondedAt?.toISOString() ?? null,
});

export const toCustomOrder = (
  row: RequestRow,
  parts: { attachments: FileRef[]; latest: QuotationRow | null; orderId: string | null },
): CustomOrder => ({
  id: row.id,
  ref: row.ref,
  kind: row.kind,
  userId: row.userId,
  status: row.status,
  productRefId: row.productId,
  collectionId: row.collectionId,
  description: row.description,
  quantity: row.quantity,
  requestedSize: row.requestedSize,
  preferredColours: row.preferredColours,
  designPreferences: row.designPreferences,
  namesOrMessages: row.namesOrMessages,
  neededByDate: row.neededByDate,
  attachments: parts.attachments,
  latestQuotation: parts.latest ? toQuotation(parts.latest) : null,
  orderId: parts.orderId,
  createdAt: row.createdAt.toISOString(),
});
