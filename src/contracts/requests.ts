/** Custom and bulk requests, quotations and the messages about them. */
import { z } from 'zod';
import type { CustomOrder, FileRef, IsoDateTime, QuotationVersion, Uuid } from './entities';
import type { CustomOrderStatus, OrderStatus, Role } from './enums';
import { mobileSchema } from './identity/schemas';
import type { OrderDetail } from './orders';

/** Photos allowed on one request or one message (D9). */
export const REQUEST_MAX_PHOTOS = 5;

export const REQUEST_STATUSES: readonly CustomOrderStatus[] = [
  'submitted', 'under_review', 'quoted', 'accepted', 'rejected', 'expired', 'withdrawn',
];

/** The status moves the admin may ask for directly. Quoting and the customer's answers have their own requests. */
export const ADMIN_REQUEST_MOVES: Record<CustomOrderStatus, CustomOrderStatus[]> = {
  submitted: ['under_review', 'rejected'],
  under_review: ['rejected'],
  quoted: ['under_review'],
  accepted: [],
  rejected: ['under_review'],
  expired: ['under_review'],
  withdrawn: [],
};

/** States in which the admin may write a new quotation. */
export const QUOTABLE_STATUSES: readonly CustomOrderStatus[] = ['submitted', 'under_review', 'quoted', 'rejected', 'expired'];

/** A customer may withdraw before accepting (D15). */
export const WITHDRAWABLE_STATUSES: readonly CustomOrderStatus[] = ['submitted', 'under_review', 'quoted'];

const optionalText = (max: number) =>
  z.string().trim().max(max, `Use at most ${max} characters.`).nullish().transform((value) => value || null);

const requiredText = (what: string, min: number, max: number) =>
  z.string({ error: what }).trim().min(min, what).max(max, `Use at most ${max} characters.`);

const optionalId = z
  .union([z.uuid(), z.literal('')])
  .nullish()
  .transform((value) => value || null);

const photoIds = z
  .array(z.uuid())
  .max(REQUEST_MAX_PHOTOS, `Attach at most ${REQUEST_MAX_PHOTOS} photos.`)
  .default([])
  .transform((ids) => [...new Set(ids)]);

/* ---- Customer ---- */

export const submitRequestSchema = z.object({
  kind: z.enum(['custom', 'bulk']),
  productId: optionalId,
  collectionId: optionalId,
  description: requiredText('Describe what you want (at least 10 characters).', 10, 2000),
  quantity: z.number({ error: 'Enter how many you need.' }).int('Enter a whole number.').min(1, 'Enter how many you need.').max(10_000, 'Enter at most 10,000.'),
  requestedSize: optionalText(100),
  preferredColours: optionalText(200),
  designPreferences: optionalText(1000),
  namesOrMessages: optionalText(200),
  neededByDate: z
    .union([z.iso.date('Choose a date.'), z.literal('')])
    .nullish()
    .transform((value) => value || null),
  contactPhone: mobileSchema,
  attachmentFileIds: photoIds,
});

export const requestMessageSchema = z.object({
  body: requiredText('Write a message.', 1, 1000),
  attachmentFileIds: photoIds,
});

export const withdrawRequestSchema = z.object({ reason: optionalText(300) });
export const rejectQuotationSchema = z.object({ reason: optionalText(300) });
export const acceptQuotationSchema = z.object({
  /** Where to deliver. */
  addressId: z.uuid({ error: 'Choose a delivery address.' }),
});

export interface RequestMessage {
  id: Uuid;
  authorRole: Role;
  body: string;
  attachments: FileRef[];
  createdAt: IsoDateTime;
}

export type CustomOrderListItem = CustomOrder & {
  /** Status of the order made from the accepted quotation. */
  orderStatus: OrderStatus | null;
};

/** A request as its customer sees it. Drafts and internal notes never appear. */
export interface CustomRequestDetail {
  request: CustomOrder;
  /** Sent versions, newest first. */
  quotations: QuotationVersion[];
  messages: RequestMessage[];
  /** The order made from the accepted quotation: progress and money. */
  order: OrderDetail | null;
  collectionName: string | null;
  productName: string | null;
  canWithdraw: boolean;
}

/* ---- Admin ---- */

const page = z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1).max(10_000)).default(1);
const pageSize = z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1).max(100)).default(20);

export const adminRequestQuerySchema = z.object({
  q: z.string().trim().max(100).optional().transform((value) => value || undefined),
  kind: z.enum(['custom', 'bulk']).optional(),
  status: z.enum(REQUEST_STATUSES as [CustomOrderStatus, ...CustomOrderStatus[]]).optional(),
  customer: z.uuid().optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  page,
  pageSize,
});

export const adminRequestStatusSchema = z
  .object({
    toStatus: z.enum(['under_review', 'rejected']),
    reason: optionalText(300),
  })
  .superRefine((value, context) => {
    if (value.toStatus === 'rejected' && (value.reason?.length ?? 0) < 5) {
      context.addIssue({ code: 'custom', path: ['reason'], message: 'Write why the request is declined (at least 5 characters).' });
    }
  });

export const quotationSchema = z
  .object({
    amountPaise: z.number({ error: 'Enter the amount.' }).int().min(100, 'Enter the amount.').max(100_000_000, 'That amount is too large.'),
    discountPaise: z.number().int().min(0).max(100_000_000).default(0),
    description: requiredText('Describe what the price includes (at least 10 characters).', 10, 1000),
    customerNote: optionalText(500),
    validUntil: z.iso.datetime({ error: 'Choose until when the price is valid.', offset: true }),
  })
  .refine((value) => value.discountPaise < value.amountPaise, { path: ['discountPaise'], message: 'The discount must be less than the amount.' });

export const requestNoteSchema = z.object({ body: requiredText('Write a note.', 1, 1000) });

export interface RequestCustomer {
  id: Uuid;
  name: string;
  email: string | null;
  phoneE164: string | null;
}

export interface AdminRequestMessage {
  id: Uuid;
  at: IsoDateTime;
  from: Role;
  body: string;
  attachments: FileRef[];
}

export interface RequestEvent {
  id: Uuid;
  at: IsoDateTime;
  title: string;
  detail: string | null;
}

export interface AdminRequest extends CustomOrder {
  customer: RequestCustomer;
  contactPhoneE164: string;
  collectionName: string | null;
  productName: string | null;
  /** Every version, drafts included, newest first. */
  quotations: QuotationVersion[];
  messages: AdminRequestMessage[];
  notes: { id: Uuid; at: IsoDateTime; body: string }[];
  events: RequestEvent[];
  /** Reference of the order made from the accepted quotation (the same number, D23). */
  orderRef: string | null;
}
