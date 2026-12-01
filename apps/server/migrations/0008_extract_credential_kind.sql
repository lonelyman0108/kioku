ALTER TABLE "dream_suggestions" DROP CONSTRAINT "dream_suggestions_kind_check";
--> statement-breakpoint
ALTER TABLE "dream_suggestions" ADD CONSTRAINT "dream_suggestions_kind_check" CHECK ("dream_suggestions"."kind" in ('distill_episode', 'merge_duplicates', 'mark_stale', 'update', 'tidy', 'link_entries', 'adjust_boot_mode', 'extract_credential'));
