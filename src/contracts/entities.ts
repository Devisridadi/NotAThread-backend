/** Shapes that cross the API boundary (ARCHITECTURE.md 0.7). */
import type {
  CustomOrderStatus,
  FulfilmentType,
  OrderStatus,
  OrderType,
  PaymentKind,
  PaymentMethod,
  PaymentStatus,
  QuotationStatus,
  ReviewStatus,
  Role,
} from './enums';

export type Uuid = string;
export type Paise = number; // integer INR minor units, never float
export type IsoDateTime = string; // UTC ISO-8601

export interface User {
  id: Uuid; role: Role; name: string;
  email: string | null; // null only for customers the admin added without one (WhatsApp and other direct sales)
  mobileE164: string | null; // null only for Google users who have not added one yet
  hasPassword: boolean; hasGoogle: boolean; status: 'active' | 'disabled'; createdAt: IsoDateTime;
}

export interface Address {
  id: Uuid; label: string; recipientName: string; phoneE164: string;
  line1: string; line2: string | null; landmark: string | null;
  /** `state` and `pinCode` (the postal code) are empty where a country has none. */
  city: string; state: string; pinCode: string; countryCode: string; isDefault: boolean;
}

export interface FileRef {
  id: Uuid; url: string; mimeType: string; width: number | null; height: number | null; alt: string | null;
  /** Smaller copies, when they exist: 320 and 800 pixels wide. */
  thumbUrl?: string; mediumUrl?: string;
  /** A piece on a transparent background: shown whole, not cropped. */
  transparent?: boolean;
}

export interface Collection {
  id: Uuid; slug: string; name: string; description: string | null;
  image: FileRef | null; sortOrder: number; isVisible: boolean;
}

export interface Subcategory {
  id: Uuid; collectionId: Uuid; slug: string; name: string; sortOrder: number; isVisible: boolean;
}

export interface ProductVariant {
  id: Uuid; sku: string; size: string | null; colour: string | null; design: string | null;
  pricePaise: Paise; comparePricePaise: Paise | null;
  inStock: boolean; stockQuantity: number | null; // number shown only if admin enabled "show stock"
}

export interface CustomisationField {
  key: string; label: string; type: 'text' | 'select' | 'textarea'; required: boolean; options?: string[];
}

export interface Product {
  id: Uuid; slug: string; name: string; description: string; collectionId: Uuid; subcategoryId: Uuid | null;
  fulfilmentType: FulfilmentType; status: 'draft' | 'published' | 'archived';
  images: FileRef[]; variants: ProductVariant[]; leadTimeDays: number | null;
  customisationFields: CustomisationField[]; isFeatured: boolean;
  ratingAverage: number | null; ratingCount: number; createdAt: IsoDateTime;
}

export interface AppliedPromotion {
  promotionId: Uuid; code: string | null; name: string;
  /** What it reduced: the pieces (discount) or the delivery charge (the amount waived). */
  target: 'items' | 'delivery'; discountPaise: Paise;
}

export interface PriceBreakdown {
  subtotalPaise: Paise; discountPaise: Paise; deliveryChargePaise: Paise;
  taxPaise: Paise; // 0 in v1
  totalPaise: Paise; appliedPromotions: AppliedPromotion[]; deliveryRule: string;
}

export interface OrderItem {
  id: Uuid; productId: Uuid | null; variantId: Uuid | null; nameSnapshot: string; variantSnapshot: string | null;
  unitPricePaise: Paise; quantity: number; lineTotalPaise: Paise; customisation: Record<string, string> | null;
}

export interface Order {
  id: Uuid; ref: string; type: OrderType; userId: Uuid; status: OrderStatus; paymentStatus: PaymentStatus;
  items: OrderItem[]; shippingAddress: Omit<Address, 'id' | 'isDefault' | 'label'>;
  /** True while the shop has still to add the delivery charge: the total does not include it yet. */
  deliveryPending: boolean;
  pricing: PriceBreakdown; paidPaise: Paise; balancePaise: Paise; refundedPaise: Paise;
  customOrderId: Uuid | null; quotationVersionId: Uuid | null;
  placedAt: IsoDateTime; productionStartedAt: IsoDateTime | null; deliveredAt: IsoDateTime | null;
  cancelledAt: IsoDateTime | null; cancelReason: string | null; canCustomerCancel: boolean;
}

export interface QuotationVersion {
  id: Uuid; customOrderId: Uuid; version: number; status: QuotationStatus;
  amountPaise: Paise; discountPaise: Paise; description: string; customerNote: string | null;
  validUntil: IsoDateTime | null; sentAt: IsoDateTime | null; respondedAt: IsoDateTime | null;
}

export interface CustomOrder {
  id: Uuid; ref: string; kind: 'custom' | 'bulk'; userId: Uuid; status: CustomOrderStatus;
  productRefId: Uuid | null; collectionId: Uuid | null; description: string; quantity: number;
  requestedSize: string | null; preferredColours: string | null; designPreferences: string | null;
  namesOrMessages: string | null; neededByDate: string | null; attachments: FileRef[];
  latestQuotation: QuotationVersion | null; orderId: Uuid | null; createdAt: IsoDateTime;
}

export interface Payment {
  id: Uuid; orderId: Uuid; kind: PaymentKind; method: PaymentMethod; amountPaise: Paise;
  reference: string | null; receivedAt: IsoDateTime; status: 'recorded' | 'voided';
}

export interface Review {
  id: Uuid; userDisplayName: string; productId: Uuid | null; orderId: Uuid; rating: 1 | 2 | 3 | 4 | 5;
  body: string; images: FileRef[]; status: ReviewStatus; createdAt: IsoDateTime;
}

export interface Notification {
  id: Uuid; type: string; title: string; body: string; linkPath: string | null;
  readAt: IsoDateTime | null; createdAt: IsoDateTime;
}
