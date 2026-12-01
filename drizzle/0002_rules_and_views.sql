-- Database rules (ARCHITECTURE.md 2.4) and the reporting views.

-- Keeps updated_at current on every table that has it.
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
--> statement-breakpoint
DO $$
DECLARE
  target record;
BEGIN
  FOR target IN
    SELECT c.table_name FROM information_schema.columns c
    JOIN information_schema.tables t USING (table_schema, table_name)
    WHERE c.table_schema = 'public' AND c.column_name = 'updated_at' AND t.table_type = 'BASE TABLE'
  LOOP
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION set_updated_at()',
      target.table_name || '_set_updated_at', target.table_name
    );
  END LOOP;
END
$$;
--> statement-breakpoint
-- Records that are only ever added to. This holds even for the owner of the tables.
CREATE OR REPLACE FUNCTION refuse_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% records cannot be changed or removed', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END
$$;
--> statement-breakpoint
CREATE TRIGGER audit_logs_append_only BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION refuse_change();
--> statement-breakpoint
CREATE TRIGGER order_status_history_append_only BEFORE UPDATE OR DELETE ON order_status_history
  FOR EACH ROW EXECUTE FUNCTION refuse_change();
--> statement-breakpoint
-- A wrong payment is voided, never deleted.
CREATE TRIGGER payments_never_deleted BEFORE DELETE ON payments
  FOR EACH ROW EXECUTE FUNCTION refuse_change();
--> statement-breakpoint
-- A quotation is fixed once it leaves draft (D8): only its status and the customer's answer may change.
CREATE OR REPLACE FUNCTION protect_sent_quotation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'draft' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a quotation that has been sent cannot be removed' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.status = 'draft'
     OR (NEW.request_id, NEW.version, NEW.amount_paise, NEW.discount_paise, NEW.description, NEW.customer_note,
         NEW.valid_until, NEW.sent_at, NEW.created_by_admin_id)
        IS DISTINCT FROM
        (OLD.request_id, OLD.version, OLD.amount_paise, OLD.discount_paise, OLD.description, OLD.customer_note,
         OLD.valid_until, OLD.sent_at, OLD.created_by_admin_id)
  THEN
    RAISE EXCEPTION 'a quotation that has been sent cannot be edited' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER quotation_versions_immutable BEFORE UPDATE OR DELETE ON quotation_versions
  FOR EACH ROW EXECUTE FUNCTION protect_sent_quotation();
--> statement-breakpoint
-- Reporting views (read by the reporting module only). Days are India days (D24).
-- Owned by orders.
CREATE VIEW rpt_orders_daily AS
SELECT
  (placed_at AT TIME ZONE 'Asia/Kolkata')::date AS day,
  type,
  status,
  count(*)::int AS order_count,
  sum(total_paise)::bigint AS total_paise,
  sum(paid_paise)::bigint AS paid_paise,
  sum(refunded_paise)::bigint AS refunded_paise
FROM orders
GROUP BY 1, 2, 3;
--> statement-breakpoint
-- Owned by orders.
CREATE VIEW rpt_best_sellers AS
SELECT
  (o.placed_at AT TIME ZONE 'Asia/Kolkata')::date AS day,
  o.type,
  i.product_id,
  i.name_snapshot AS product_name,
  sum(i.quantity)::int AS quantity,
  sum(i.line_total_paise)::bigint AS revenue_paise
FROM order_items i
JOIN orders o ON o.id = i.order_id
WHERE o.status <> 'cancelled'
GROUP BY 1, 2, 3, 4;
--> statement-breakpoint
-- Owned by payments.
CREATE VIEW rpt_payments_summary AS
SELECT
  (received_at AT TIME ZONE 'Asia/Kolkata')::date AS day,
  method,
  kind,
  count(*)::int AS payment_count,
  sum(amount_paise)::bigint AS amount_paise
FROM payments
WHERE status = 'recorded'
GROUP BY 1, 2, 3;
