ALTER TABLE "addresses" DROP CONSTRAINT "addresses_pin_check";--> statement-breakpoint
ALTER TABLE "addresses" ADD COLUMN "country_code" text DEFAULT 'IN' NOT NULL;--> statement-breakpoint
ALTER TABLE "addresses" ADD CONSTRAINT "addresses_country_check" CHECK ("addresses"."country_code" ~ '^[A-Z]{2}$');--> statement-breakpoint
ALTER TABLE "addresses" ADD CONSTRAINT "addresses_pin_check" CHECK (("addresses"."country_code" = 'IN' and "addresses"."pin_code" ~ '^[1-9][0-9]{5}$') or ("addresses"."country_code" <> 'IN' and "addresses"."pin_code" ~ '^[A-Z0-9 -]{0,12}$'));