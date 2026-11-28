export type Role = 'customer' | 'admin';
export type FulfilmentType = 'ready_made' | 'made_to_order' | 'quotation_only';
export type OrderType = 'regular' | 'custom';
export type OrderStatus =
  | 'placed'
  | 'confirmed'
  | 'in_production'
  | 'quality_check'
  | 'ready_for_delivery'
  | 'out_for_delivery'
  | 'delivered'
  | 'cancelled';
export type PaymentStatus = 'unpaid' | 'partially_paid' | 'paid' | 'partially_refunded' | 'refunded';
export type CustomOrderStatus =
  | 'submitted'
  | 'under_review'
  | 'quoted'
  | 'accepted'
  | 'rejected'
  | 'expired'
  | 'withdrawn';
export type QuotationStatus = 'draft' | 'sent' | 'accepted' | 'rejected' | 'expired' | 'superseded';
export type PaymentKind = 'cod_collection' | 'advance' | 'balance' | 'offline';
export type PaymentMethod = 'cash' | 'upi_offline' | 'bank_transfer' | 'other';
export type RefundStatus = 'pending' | 'approved' | 'processed' | 'rejected';
export type ReviewStatus = 'pending' | 'approved' | 'rejected' | 'hidden';
