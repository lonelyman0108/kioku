ALTER TABLE "dream_suggestions" ADD COLUMN IF NOT EXISTS "proposed_patch" jsonb;
--> statement-breakpoint
WITH ranked AS (
  SELECT
    id,
    entry_ids[1] AS target_entry_id,
    proposed_links,
    reason,
    created_at,
    ROW_NUMBER() OVER (
      PARTITION BY entry_ids[1]
      ORDER BY created_at DESC, id DESC
    ) AS rn,
    COUNT(*) OVER (PARTITION BY entry_ids[1]) AS grp_cnt
  FROM "dream_suggestions"
  WHERE status = 'pending'
    AND kind = 'link_entries'
    AND array_length(entry_ids, 1) = 1
),
dups AS (
  SELECT * FROM ranked WHERE grp_cnt > 1
),
exploded_links AS (
  SELECT
    d.target_entry_id,
    lower(btrim(elem->>'targetShortId')) AS target_short_id,
    elem,
    d.rn AS row_rn,
    ord.idx AS elem_idx,
    (
      (CASE WHEN NULLIF(btrim(COALESCE(elem->>'relation', '')), '') IS NOT NULL THEN 1 ELSE 0 END) +
      (CASE WHEN NULLIF(btrim(COALESCE(elem->>'anchorHeading', '')), '') IS NOT NULL THEN 1 ELSE 0 END) +
      (CASE WHEN NULLIF(btrim(COALESCE(elem->>'reason', '')), '') IS NOT NULL THEN 1 ELSE 0 END) +
      (CASE WHEN NULLIF(btrim(COALESCE(elem->>'targetTitle', '')), '') IS NOT NULL THEN 1 ELSE 0 END)
    ) AS completeness
  FROM dups d
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE
      WHEN jsonb_typeof(d.proposed_links) = 'array' THEN d.proposed_links
      ELSE '[]'::jsonb
    END
  ) WITH ORDINALITY AS ord(elem, idx)
  WHERE NULLIF(btrim(COALESCE(elem->>'targetShortId', '')), '') IS NOT NULL
),
dedup_links AS (
  SELECT DISTINCT ON (target_entry_id, target_short_id)
    target_entry_id,
    target_short_id,
    elem,
    row_rn,
    elem_idx
  FROM exploded_links
  ORDER BY target_entry_id, target_short_id, completeness DESC, row_rn ASC, elem_idx ASC
),
capped_links AS (
  SELECT
    target_entry_id,
    elem,
    ROW_NUMBER() OVER (
      PARTITION BY target_entry_id
      ORDER BY row_rn ASC, elem_idx ASC, target_short_id ASC
    ) AS link_rn
  FROM dedup_links
),
merged_links AS (
  SELECT
    target_entry_id,
    jsonb_agg(elem ORDER BY link_rn ASC) AS proposed_links
  FROM capped_links
  WHERE link_rn <= 12
  GROUP BY target_entry_id
),
dedup_reasons AS (
  SELECT DISTINCT ON (target_entry_id, btrim(reason))
    target_entry_id,
    btrim(reason) AS reason_text,
    rn
  FROM dups
  WHERE NULLIF(btrim(reason), '') IS NOT NULL
  ORDER BY target_entry_id, btrim(reason), rn ASC
),
merged_reasons AS (
  SELECT
    target_entry_id,
    left(string_agg(reason_text, '；' ORDER BY rn ASC), 300) AS reason
  FROM dedup_reasons
  GROUP BY target_entry_id
),
removed AS (
  DELETE FROM "dream_suggestions" ds
  USING dups d
  WHERE ds.id = d.id AND d.rn > 1
  RETURNING ds.id
)
UPDATE "dream_suggestions" ds
SET
  proposed_links = COALESCE(ml.proposed_links, ds.proposed_links),
  reason = COALESCE(NULLIF(mr.reason, ''), ds.reason)
FROM dups keeper
LEFT JOIN merged_links ml ON ml.target_entry_id = keeper.target_entry_id
LEFT JOIN merged_reasons mr ON mr.target_entry_id = keeper.target_entry_id
WHERE ds.id = keeper.id AND keeper.rn = 1;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "dream_suggestions_pending_link_entries_uidx"
  ON "dream_suggestions" ((entry_ids[1]))
  WHERE status = 'pending' AND kind = 'link_entries' AND array_length(entry_ids, 1) = 1;
