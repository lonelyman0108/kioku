CREATE TABLE "audit_logs" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"category" text NOT NULL,
	"action" text NOT NULL,
	"outcome" text NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" uuid,
	"actor_key_prefix" text,
	"actor_name" text,
	"actor_runtime" text,
	"target_type" text,
	"target_id" text,
	"client_ip" text,
	"meta" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_logs_category_check" CHECK ("audit_logs"."category" in ('credential', 'auth', 'key', 'data', 'config')),
	CONSTRAINT "audit_logs_action_format" CHECK ("audit_logs"."action" ~ '^[a-z][a-z0-9_]{1,31}\.[a-z][a-z0-9_]{1,31}$'),
	CONSTRAINT "audit_logs_outcome_check" CHECK ("audit_logs"."outcome" in ('ok', 'denied', 'error')),
	CONSTRAINT "audit_logs_actor_type_check" CHECK ("audit_logs"."actor_type" in ('console', 'key', 'system', 'anonymous')),
	CONSTRAINT "audit_logs_target_type_check" CHECK ("audit_logs"."target_type" is null or "audit_logs"."target_type" in ('credential', 'api_key', 'device_grant', 'session', 'account', 'entry', 'transfer', 'settings'))
);
--> statement-breakpoint
ALTER TABLE "credentials" ADD COLUMN "last_used_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "audit_logs_created_id_idx" ON "audit_logs" USING btree ("created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "audit_logs_target_created_idx" ON "audit_logs" USING btree ("target_type","target_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "audit_logs"."target_type" is not null and "audit_logs"."target_id" is not null;--> statement-breakpoint
CREATE INDEX "audit_logs_actor_key_created_idx" ON "audit_logs" USING btree ("actor_key_prefix","created_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "audit_logs"."actor_key_prefix" is not null;