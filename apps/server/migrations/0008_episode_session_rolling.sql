ALTER TABLE "entries" ADD COLUMN "session_id" text;--> statement-breakpoint
ALTER TABLE "entries" ADD COLUMN "episode_turn_hashes" text[];--> statement-breakpoint
ALTER TABLE "turn_buffer" ADD COLUMN "turn_hash" text;--> statement-breakpoint
CREATE INDEX "entries_episodes_session_idx" ON "entries" USING btree ("device_key","project_slug","session_id","updated_at" DESC NULLS LAST) WHERE "entries"."kind" = 'episode' and "entries"."session_id" is not null;