-- Extensions, id and reference-number functions used by the table defaults (ARCHITECTURE.md D23, 2.4).
CREATE EXTENSION IF NOT EXISTS citext;
--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS pg_trgm;
--> statement-breakpoint
-- UUIDv7: a random UUID with the time in milliseconds in the first six bytes and the version set to 7.
CREATE OR REPLACE FUNCTION uuid_generate_v7() RETURNS uuid LANGUAGE sql VOLATILE AS $$
  SELECT encode(
    set_bit(
      set_bit(
        overlay(
          uuid_send(gen_random_uuid())
          PLACING substring(int8send(floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3)
          FROM 1 FOR 6
        ),
        52, 1
      ),
      53, 1
    ),
    'hex'
  )::uuid
$$;
--> statement-breakpoint
CREATE SEQUENCE IF NOT EXISTS order_ref_seq;
--> statement-breakpoint
CREATE SEQUENCE IF NOT EXISTS custom_ref_seq;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION next_order_ref() RETURNS text LANGUAGE sql VOLATILE AS $$
  SELECT 'NAT-ORD-' || lpad(n::text, greatest(6, length(n::text)), '0')
  FROM (SELECT nextval('order_ref_seq') AS n) AS next
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION next_custom_ref() RETURNS text LANGUAGE sql VOLATILE AS $$
  SELECT 'NAT-CUS-' || lpad(n::text, greatest(6, length(n::text)), '0')
  FROM (SELECT nextval('custom_ref_seq') AS n) AS next
$$;
