-- PostgreSQL requires the new enum value to be committed before the index and
-- constraints below can use it. A retry can reuse the committed value.
BEGIN;
ALTER TYPE "PlanStatus" ADD VALUE IF NOT EXISTS 'PAUSED';
COMMIT;

BEGIN;

-- Keep one resumable update workspace per plan. Approved drafts remain as the
-- immutable source of their saved revisions and are intentionally excluded.
-- Older application versions could create another refresh draft when the
-- existing draft had edited constraints. Keep the most recently updated
-- workspace and detach any assessment setup before removing duplicate stale
-- workspaces. Their issued request snapshots are removed by the draft FK.
WITH ranked AS (
  SELECT
    id,
    ROW_NUMBER() OVER (
      PARTITION BY user_id, plan_id
      ORDER BY updated_at DESC, id ASC
    ) AS rank
  FROM plan_drafts
  WHERE plan_id IS NOT NULL AND state <> 'APPROVED'
), duplicates AS (
  SELECT id FROM ranked WHERE rank > 1
)
UPDATE plan_setups
SET draft_id = NULL
WHERE draft_id IN (SELECT id FROM duplicates);

WITH ranked AS (
  SELECT
    id,
    ROW_NUMBER() OVER (
      PARTITION BY user_id, plan_id
      ORDER BY updated_at DESC, id ASC
    ) AS rank
  FROM plan_drafts
  WHERE plan_id IS NOT NULL AND state <> 'APPROVED'
)
DELETE FROM plan_drafts
WHERE id IN (SELECT id FROM ranked WHERE rank > 1);

-- Run the deferred foreign-key checks before indexing the drafts table.
SET CONSTRAINTS ALL IMMEDIATE;

CREATE UNIQUE INDEX "plan_drafts_one_active_update_per_plan"
  ON "plan_drafts" ("user_id", "plan_id")
  WHERE "plan_id" IS NOT NULL AND "state" <> 'APPROVED';

CREATE TABLE "plan_pauses" (
  "id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "plan_id" UUID NOT NULL,
  "start_date" DATE NOT NULL,
  "end_date" DATE,
  "started_at" TIMESTAMPTZ(6) NOT NULL,
  "ended_at" TIMESTAMPTZ(6),
  CONSTRAINT "plan_pauses_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "plan_pauses_dates_check" CHECK ("end_date" IS NULL OR "end_date" >= "start_date"),
  CONSTRAINT "plan_pauses_instants_check" CHECK (
    ("end_date" IS NULL AND "ended_at" IS NULL) OR
    ("end_date" IS NOT NULL AND "ended_at" IS NOT NULL AND "ended_at" >= "started_at")
  ),
  CONSTRAINT "plan_pauses_owner_plan_fkey" FOREIGN KEY ("user_id", "plan_id")
    REFERENCES "training_plans" ("user_id", "id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "plan_pauses_user_id_plan_id_start_date_idx"
  ON "plan_pauses" ("user_id", "plan_id", "start_date");
CREATE UNIQUE INDEX "plan_pauses_one_open_per_plan"
  ON "plan_pauses" ("user_id", "plan_id") WHERE "end_date" IS NULL;

ALTER TABLE "planned_workouts" ADD COLUMN "removed_by_pause" BOOLEAN NOT NULL DEFAULT false;

CREATE UNIQUE INDEX "training_plans_one_current_per_user"
  ON "training_plans" ("user_id") WHERE "status" IN ('ACTIVE', 'PAUSED');
DROP INDEX "training_plans_one_active_per_user";

ALTER TABLE "training_plans"
  DROP CONSTRAINT "training_plans_lifecycle_check",
  ADD CONSTRAINT "training_plans_lifecycle_check" CHECK (
    ("status" = 'ACTIVE' AND "ended_at" IS NULL AND NOT "remote_cleanup_requested") OR
    ("status" = 'PAUSED' AND "ended_at" IS NULL AND "remote_cleanup_requested") OR
    ("status" IN ('COMPLETED', 'CANCELED') AND "ended_at" IS NOT NULL)
  );

CREATE OR REPLACE FUNCTION guard_terminal_training_plan() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('COMPLETED', 'CANCELED') AND
    (NEW.status IS DISTINCT FROM OLD.status OR NEW.current_revision_id IS DISTINCT FROM OLD.current_revision_id OR NEW.ended_at IS DISTINCT FROM OLD.ended_at)
  THEN
    IF NOT (OLD.status = 'COMPLETED' AND NEW.status = 'ACTIVE'
      AND NEW.current_revision_id IS NOT DISTINCT FROM OLD.current_revision_id
      AND NEW.ended_at IS NULL AND NOT NEW.remote_cleanup_requested)
    THEN RAISE EXCEPTION 'Terminal training plans are read-only'; END IF;
  END IF;
  RETURN NEW;
END;
$$;

COMMIT;
