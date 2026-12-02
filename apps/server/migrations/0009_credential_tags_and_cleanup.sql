ALTER TABLE "credentials" DROP CONSTRAINT IF EXISTS "credentials_provider_check";--> statement-breakpoint
ALTER TABLE "model_call_logs" DROP CONSTRAINT IF EXISTS "model_call_logs_cost_currency_check";--> statement-breakpoint
ALTER TABLE "credentials" ADD COLUMN "tags" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
UPDATE "credentials" SET "tags" = ARRAY["kind"] WHERE "kind" <> 'secret' AND cardinality("tags") = 0;--> statement-breakpoint
ALTER TABLE "credentials" DROP COLUMN IF EXISTS "provider";--> statement-breakpoint
ALTER TABLE "credentials" DROP COLUMN IF EXISTS "external_ref";--> statement-breakpoint
ALTER TABLE "model_call_logs" DROP COLUMN IF EXISTS "estimated_cost_micros";--> statement-breakpoint
ALTER TABLE "model_call_logs" DROP COLUMN IF EXISTS "cost_currency";--> statement-breakpoint
ALTER TABLE "model_usage_daily" DROP COLUMN IF EXISTS "estimated_cost_micros";
