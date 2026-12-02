-- Reporting views for the dashboard, reports, customers and the audit log (task 18). Days are India days (D24).
DROP VIEW rpt_orders_daily;
--> statement-breakpoint
-- Owned by orders.
CREATE VIEW rpt_orders_daily AS
SELECT
  (placed_at AT TIME ZONE 'Asia/Kolkata')::date AS day,
  type,
  status,
  count(*)::int AS order_count,
  sum(subtotal_paise + delivery_charge_paise + tax_paise)::bigint AS gross_paise,
  sum(discount_paise)::bigint AS discount_paise,
  sum(total_paise)::bigint AS total_paise,
  sum(paid_paise)::bigint AS paid_paise,
  sum(refunded_paise)::bigint AS refunded_paise,
  sum(CASE WHEN status = 'cancelled' THEN 0 ELSE greatest(total_paise - paid_paise, 0) END)::bigint AS outstanding_paise
FROM orders
GROUP BY 1, 2, 3;
--> statement-breakpoint
DROP VIEW rpt_payments_summary;
--> statement-breakpoint
-- Owned by payments. The day is the day the money was received.
CREATE VIEW rpt_payments_summary AS
SELECT
  (p.received_at AT TIME ZONE 'Asia/Kolkata')::date AS day,
  o.type,
  p.method,
  p.kind,
  count(*)::int AS payment_count,
  sum(p.amount_paise)::bigint AS amount_paise
FROM payments p
JOIN orders o ON o.id = p.order_id
WHERE p.status = 'recorded'
GROUP BY 1, 2, 3, 4;
--> statement-breakpoint
-- Owned by payments. The day is the day the money was paid back.
CREATE VIEW rpt_refunds_daily AS
SELECT
  (r.processed_at AT TIME ZONE 'Asia/Kolkata')::date AS day,
  o.type,
  count(*)::int AS refund_count,
  sum(r.amount_paise)::bigint AS amount_paise
FROM refunds r
JOIN orders o ON o.id = r.order_id
WHERE r.status = 'processed' AND r.processed_at IS NOT NULL
GROUP BY 1, 2;
--> statement-breakpoint
-- Owned by orders: one line for each order, without anything about the customer.
CREATE VIEW rpt_sales_orders AS
SELECT
  (o.placed_at AT TIME ZONE 'Asia/Kolkata')::date AS day,
  o.placed_at,
  o.ref,
  o.type,
  o.status,
  o.discount_paise,
  o.total_paise,
  o.paid_paise,
  o.refunded_paise,
  CASE WHEN o.status = 'cancelled' THEN 0 ELSE greatest(o.total_paise - o.paid_paise, 0) END AS outstanding_paise,
  coalesce((SELECT string_agg(i.quantity || ' x ' || i.name_snapshot, '; ' ORDER BY i.created_at, i.id) FROM order_items i WHERE i.order_id = o.id), '') AS items
FROM orders o;
--> statement-breakpoint
-- What waits for the admin now.
CREATE VIEW rpt_attention AS
SELECT
  (SELECT count(*) FROM orders WHERE status = 'placed')::int AS new_orders,
  (SELECT count(*) FROM custom_requests WHERE status IN ('submitted', 'under_review'))::int AS open_requests,
  (SELECT count(*) FROM reviews WHERE status = 'pending')::int AS pending_reviews,
  (SELECT count(*) FROM email_deliveries WHERE status IN ('failed', 'bounced'))::int AS failed_emails,
  (SELECT count(*) FROM inventory_items s
     JOIN product_variants v ON v.id = s.variant_id AND v.is_active
     JOIN products p ON p.id = v.product_id AND p.status = 'published'
   WHERE s.quantity_on_hand <= s.low_stock_threshold)::int AS low_stock,
  (SELECT count(*) FROM materials WHERE is_active AND quantity_on_hand <= low_threshold)::int AS low_materials,
  (SELECT count(*) FROM contact_enquiries WHERE status = 'new')::int AS new_enquiries;
--> statement-breakpoint
CREATE VIEW rpt_customer_totals AS
SELECT
  u.id AS user_id,
  coalesce(o.orders, 0)::int AS orders,
  coalesce(o.spent, 0)::bigint AS spent_paise,
  coalesce(o.due, 0)::bigint AS due_paise,
  coalesce(r.requests, 0)::int AS requests
FROM users u
LEFT JOIN (
  SELECT user_id, count(*) AS orders, sum(paid_paise - refunded_paise) AS spent, sum(greatest(total_paise - paid_paise, 0)) AS due
  FROM orders WHERE status <> 'cancelled' GROUP BY user_id
) o ON o.user_id = u.id
LEFT JOIN (SELECT user_id, count(*) AS requests FROM custom_requests GROUP BY user_id) r ON r.user_id = u.id
WHERE u.role = 'customer';
--> statement-breakpoint
-- The audit trail with a readable target. No before or after values, no addresses.
CREATE VIEW rpt_audit_log AS
SELECT
  a.id,
  a.created_at,
  (a.created_at AT TIME ZONE 'Asia/Kolkata')::date AS day,
  a.actor_user_id,
  CASE a.actor_role WHEN 'admin' THEN coalesce(actor.name, 'Admin') WHEN 'system' THEN 'System' ELSE coalesce(actor.name, 'Visitor') END AS actor,
  a.action,
  a.entity_type,
  coalesce(
    o.ref,
    q.ref,
    target_user.name,
    product.name,
    material.name,
    collection.name,
    initcap(replace(a.entity_type, '_', ' '))
  ) AS target,
  a.reason,
  left(a.ip_hash, 8) AS source
FROM audit_logs a
LEFT JOIN users actor ON actor.id = a.actor_user_id
LEFT JOIN orders o ON a.entity_type = 'order' AND o.id::text = a.entity_id
LEFT JOIN custom_requests q ON a.entity_type = 'request' AND q.id::text = a.entity_id
LEFT JOIN users target_user ON a.entity_type = 'user' AND target_user.id::text = a.entity_id
LEFT JOIN products product ON a.entity_type = 'product' AND product.id::text = a.entity_id
LEFT JOIN materials material ON a.entity_type = 'material' AND material.id::text = a.entity_id
LEFT JOIN collections collection ON a.entity_type = 'collection' AND collection.id::text = a.entity_id;
