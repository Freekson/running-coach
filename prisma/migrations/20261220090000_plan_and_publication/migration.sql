-- Apply all plan and publication changes atomically with old application traffic paused.
BEGIN;

-- Run with publication traffic paused: old application versions cannot write
-- the four-state constraint after this transaction commits.

ALTER TABLE "workout_publications" DROP CONSTRAINT "workout_publication_bounds_check";
ALTER TABLE "workout_publication_attempts" DROP CONSTRAINT "workout_publication_attempt_bounds_check";

-- Preserve an unresolved legacy write even if its original receipt predates
-- per-write markers. A later retry must never blindly repeat that request.
UPDATE "workout_publications"
SET "pending_write" = '{"kind":"LEGACY"}'::jsonb
WHERE "status" = 'UNCERTAIN' AND "pending_write" IS NULL;

UPDATE "workout_publications"
SET "error_code" = CASE
      WHEN "status" = 'SUPERSEDED' AND "error_code" = 'STALE_BASELINE_VERIFIED' THEN 'OBSOLETE_BASELINE_VERIFIED'
      WHEN "status" = 'SUPERSEDED' THEN 'OBSOLETE_INTENT'
      ELSE "error_code"
    END,
    "status" = CASE
      WHEN "status" = 'QUEUED' THEN 'PENDING'
      WHEN "status" IN ('PUBLISHED', 'CANCELLED') THEN 'SUCCESS'
      WHEN "status" IN ('UNCERTAIN', 'SUPERSEDED') THEN 'FAILED'
      ELSE "status"
    END;

UPDATE "workout_publication_attempts"
SET "error_code" = CASE
      WHEN "status" = 'SUPERSEDED' AND "error_code" = 'STALE_BASELINE_VERIFIED' THEN 'OBSOLETE_BASELINE_VERIFIED'
      WHEN "status" = 'SUPERSEDED' THEN 'OBSOLETE_INTENT'
      WHEN "status" = 'INTERRUPTED' AND "error_code" IS NULL THEN 'RECOVERY_REQUIRED'
      ELSE "error_code"
    END,
    "status" = CASE
      WHEN "status" IN ('PUBLISHED', 'CANCELLED') THEN 'SUCCESS'
      WHEN "status" IN ('UNCERTAIN', 'INTERRUPTED', 'SUPERSEDED') THEN 'FAILED'
      ELSE "status"
    END;

ALTER TABLE "workout_publications" ALTER COLUMN "status" SET DEFAULT 'PENDING';
ALTER TABLE "workout_publications" ADD CONSTRAINT "workout_publication_bounds_check" CHECK (
  "provider" = 'INTERVALS'
  AND "publish_revision" > 0 AND "attempt_count" >= 0
  AND "operation" IN ('CREATE', 'UPDATE', 'RESCHEDULE', 'CANCEL')
  AND "status" IN ('PENDING', 'RUNNING', 'SUCCESS', 'FAILED')
  AND "payload_hash" ~ '^[0-9a-f]{64}$'
  AND ("remote_event_id" IS NULL OR "remote_event_id" > 0)
  AND (("lease_token" IS NULL AND "lease_expires_at" IS NULL AND "status" <> 'RUNNING')
    OR ("lease_token" IS NOT NULL AND "lease_expires_at" IS NOT NULL AND "status" = 'RUNNING'))
);
ALTER TABLE "workout_publication_attempts" ADD CONSTRAINT "workout_publication_attempt_bounds_check" CHECK (
  "publish_revision" > 0 AND "payload_hash" ~ '^[0-9a-f]{64}$'
  AND "status" IN ('PENDING', 'RUNNING', 'SUCCESS', 'FAILED')
  AND (("status" = 'RUNNING' AND "finished_at" IS NULL) OR ("status" <> 'RUNNING' AND "finished_at" IS NOT NULL))
);

-- END PUBLICATION STATUS MIGRATION

-- Fail safely rather than silently ending plans or orphaning published workouts.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "training_plans"
    WHERE "status" = 'ACTIVE'
    GROUP BY "user_id" HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Resolve users with multiple active training plans before this migration';
  END IF;
END $$;

CREATE UNIQUE INDEX "training_plans_one_active_per_user"
  ON "training_plans" ("user_id") WHERE "status" = 'ACTIVE';

-- Move the selected goal to a plan-creation setup; retain every assessment,
-- linked activity, publication identity and approved plan.
CREATE TABLE "plan_setups" (
  "id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "goal_id" UUID NOT NULL,
  "draft_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "plan_setups_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "plan_setups_user_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "plan_setups_goal_fkey" FOREIGN KEY ("user_id", "goal_id") REFERENCES "goals"("user_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE,
  CONSTRAINT "plan_setups_draft_fkey" FOREIGN KEY ("user_id", "goal_id", "draft_id") REFERENCES "plan_drafts"("user_id", "goal_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "plan_setups_user_id_id_key" ON "plan_setups" ("user_id", "id");
CREATE INDEX "plan_setups_user_goal_created_idx" ON "plan_setups" ("user_id", "goal_id", "created_at" DESC);

INSERT INTO "plan_setups" ("id", "user_id", "goal_id", "draft_id", "created_at")
SELECT a."id", a."user_id", a."goal_id", d."id", a."created_at"
FROM "goal_assessments" a
LEFT JOIN "plan_drafts" d ON d."user_id" = a."user_id" AND d."goal_id" = a."goal_id"
  AND d."id"::text = a."result" #>> '{assessmentSetup,draftId}';

ALTER TABLE "goal_assessments" ADD COLUMN "setup_id" UUID;
UPDATE "goal_assessments" SET "setup_id" = "id";
ALTER TABLE "goal_assessments" ALTER COLUMN "setup_id" SET NOT NULL;
ALTER TABLE "training_plans" DROP CONSTRAINT "training_plans_assessment_owner_fkey";
ALTER TABLE "goal_assessments" DROP CONSTRAINT "goal_assessments_goal_owner_fkey";
DROP INDEX "goal_assessments_one_current_per_goal";
DROP INDEX "goal_assessments_user_id_goal_id_created_at_idx";
DROP INDEX "goal_assessments_user_goal_id_key";
ALTER TABLE "goal_assessments" DROP COLUMN "goal_id";
ALTER TABLE "goal_assessments" ADD CONSTRAINT "goal_assessments_setup_owner_fkey"
  FOREIGN KEY ("user_id", "setup_id") REFERENCES "plan_setups" ("user_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "training_plans" ADD CONSTRAINT "training_plans_assessment_owner_fkey"
  FOREIGN KEY ("user_id", "goal_assessment_id") REFERENCES "goal_assessments" ("user_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE;
CREATE INDEX "goal_assessments_user_setup_created_idx" ON "goal_assessments" ("user_id", "setup_id", "created_at" DESC);
CREATE UNIQUE INDEX "goal_assessments_one_current_per_setup" ON "goal_assessments" ("user_id", "setup_id")
  WHERE "status" IN ('PENDING', 'NO_DATA', 'RECORDED', 'READY_TO_PLAN');

COMMIT;
