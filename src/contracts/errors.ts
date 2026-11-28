export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'CSRF_INVALID'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'IDEMPOTENCY_CONFLICT'
  | 'OUT_OF_STOCK'
  | 'PRICE_CHANGED'
  | 'INVALID_STATE_TRANSITION'
  | 'CANCELLATION_NOT_ALLOWED'
  | 'QUOTATION_EXPIRED'
  | 'COUPON_INVALID'
  | 'AREA_NOT_SERVICEABLE'
  | 'UPLOAD_REJECTED'
  | 'MOBILE_REQUIRED'
  | 'RATE_LIMITED'
  | 'INTERNAL_ERROR';

export interface ErrorEnvelope {
  error: {
    code: ErrorCode;
    message: string;
    details?: { field: string; issue: string }[];
    requestId: string;
  };
}
