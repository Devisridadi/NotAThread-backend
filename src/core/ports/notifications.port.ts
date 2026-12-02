import type { Tx } from '../db/database';

/** What an order email lists. */
export interface OrderEmailData {
  ref: string;
  totalPaise: number;
  items: { name: string; quantity: number; lineTotalPaise: number }[];
  /** Where the order is going, on one line. */
  deliverTo: string;
  /** The delivery charge is still to be added to the total. */
  deliveryPending?: boolean;
  /** A page that shows the order. */
  orderUrl: string;
}

/** The other emails: a heading, a few plain lines and one link. Never a password, address or phone number. */
export type NoticeTemplate =
  | 'request_received'
  | 'request_received_admin'
  | 'request_message'
  | 'request_message_admin'
  | 'quotation_sent'
  | 'quotation_expired'
  | 'quotation_response_admin'
  | 'order_status'
  | 'payment_recorded'
  | 'refund_updated'
  | 'review_received_admin'
  | 'review_moderated'
  | 'enquiry_received'
  | 'low_stock_admin'
  | 'backup_failed_admin';

export interface NoticeData {
  subject: string;
  /** Who is greeted; the shop's own alerts leave it out. */
  name?: string;
  lines: string[];
  linkUrl?: string;
  linkLabel?: string;
}

/** Something to show in the customer's notification list. */
export interface NoticeRequest {
  userId: string;
  type: string;
  title: string;
  body: string;
  linkPath: string | null;
}

/** Each email the shop sends, with the facts its text needs. */
export type EmailRequest =
  | {
      template: NoticeTemplate;
      to: string;
      data: NoticeData;
      relatedEntityType: 'order' | 'request' | 'review' | 'enquiry' | 'stock' | 'system';
      relatedEntityId: string;
    }
  | {
      template: 'password_reset';
      to: string;
      data: { name: string; resetUrl: string; expiresAt: string };
      relatedEntityType: 'user';
      relatedEntityId: string;
    }
  | {
      /** To the customer, when an order is placed. */
      template: 'order_placed';
      to: string;
      data: OrderEmailData & { name: string };
      relatedEntityType: 'order';
      relatedEntityId: string;
    }
  | {
      /** To the shop, when an order is placed. */
      template: 'order_received_admin';
      to: string;
      data: OrderEmailData & { customerName: string };
      relatedEntityType: 'order';
      relatedEntityId: string;
    }
  | {
      /** To the customer, when an order is cancelled. */
      template: 'order_cancelled';
      to: string;
      data: { name: string; ref: string; reason: string | null; orderUrl: string };
      relatedEntityType: 'order';
      relatedEntityId: string;
    };

/** The facts of one email, keeping each template with its own data. */
export type EmailContent = EmailRequest extends infer Request
  ? Request extends EmailRequest
    ? Pick<Request, 'template' | 'data'>
    : never
  : never;

export interface NotificationsPort {
  /** Records the email and queues it inside the caller's transaction. It is sent by the worker. */
  queueEmail(tx: Tx, request: EmailRequest): Promise<void>;
  /** Adds to the customer's notification list, inside the caller's transaction. */
  notify(tx: Tx, request: NoticeRequest): Promise<void>;
}
