ALTER TABLE "dream_suggestions" ADD COLUMN "priority" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "entries" ADD COLUMN "recall_injected_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "entries" ADD COLUMN "recall_used_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "entries" ADD COLUMN "last_recalled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "turn_buffer" ADD COLUMN "recalled_short_ids" text[] DEFAULT '{}' NOT NULL;