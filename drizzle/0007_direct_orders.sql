ALTER TABLE "users" DROP CONSTRAINT "users_credential_check";--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "email" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "source" text DEFAULT 'website' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_credential_check" CHECK ("users"."role" = 'customer' or ("users"."email" is not null and ("users"."password_hash" is not null or "users"."google_sub" is not null)));--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_source_check" CHECK ("orders"."source" in ('website', 'whatsapp', 'instagram', 'phone', 'in_person'));