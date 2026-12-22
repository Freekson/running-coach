-- Apply the owner-scoped links and fitness plan purpose atomically.
BEGIN;

-- Retain owner/parent checks independently of goal_id before making it optional.
-- Existing goal-scoped keys remain in place until all readers support both kinds.

CREATE UNIQUE INDEX "plan_drafts_user_id_id_key" ON "plan_drafts" ("user_id", "id");

ALTER TABLE "plan_setups"
  ADD CONSTRAINT "plan_setups_owner_draft_fkey"
  FOREIGN KEY ("user_id", "draft_id") REFERENCES "plan_drafts" ("user_id", "id")
  ON DELETE NO ACTION ON UPDATE CASCADE;

ALTER TABLE "plan_exchange_requests"
  ADD CONSTRAINT "plan_exchange_requests_owner_draft_fkey"
  FOREIGN KEY ("user_id", "draft_id") REFERENCES "plan_drafts" ("user_id", "id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "plan_drafts"
  ADD CONSTRAINT "plan_drafts_owner_plan_fkey"
  FOREIGN KEY ("user_id", "plan_id") REFERENCES "training_plans" ("user_id", "id")
  ON DELETE NO ACTION ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "plan_revisions"
  ADD CONSTRAINT "plan_revisions_owner_plan_fkey"
  FOREIGN KEY ("user_id", "plan_id") REFERENCES "training_plans" ("user_id", "id")
  ON DELETE CASCADE ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED;

-- Existing rows are goal-based. Owner/parent keys from the previous migration
-- continue to apply when goal_id is NULL. Keep the legacy composite keys too.

CREATE TYPE "PlanPurpose" AS ENUM ('GOAL', 'RUNNING_FITNESS');

ALTER TABLE "plan_setups" ADD COLUMN "purpose" "PlanPurpose" NOT NULL DEFAULT 'GOAL';
ALTER TABLE "plan_drafts" ADD COLUMN "purpose" "PlanPurpose" NOT NULL DEFAULT 'GOAL';
ALTER TABLE "training_plans" ADD COLUMN "purpose" "PlanPurpose" NOT NULL DEFAULT 'GOAL';

ALTER TABLE "plan_setups" ALTER COLUMN "goal_id" DROP NOT NULL;
ALTER TABLE "plan_drafts" ALTER COLUMN "goal_id" DROP NOT NULL;
ALTER TABLE "training_plans" ALTER COLUMN "goal_id" DROP NOT NULL;
ALTER TABLE "plan_revisions" ALTER COLUMN "goal_id" DROP NOT NULL;
ALTER TABLE "plan_exchange_requests" ALTER COLUMN "goal_id" DROP NOT NULL;
ALTER TABLE "plan_exchange_requests" DROP CONSTRAINT "plan_exchange_requests_schema_version_check";
ALTER TABLE "plan_exchange_requests" ADD CONSTRAINT "plan_exchange_requests_schema_version_check"
  CHECK ("schema_version" IN (1, 2, 3));

ALTER TABLE "plan_setups" ADD CONSTRAINT "plan_setups_purpose_check" CHECK (
  ("purpose" = 'GOAL' AND "goal_id" IS NOT NULL) OR
  ("purpose" = 'RUNNING_FITNESS' AND "goal_id" IS NULL)
);
ALTER TABLE "plan_drafts" ADD CONSTRAINT "plan_drafts_purpose_check" CHECK (
  ("purpose" = 'GOAL' AND "goal_id" IS NOT NULL) OR
  ("purpose" = 'RUNNING_FITNESS' AND "goal_id" IS NULL)
);
ALTER TABLE "training_plans" ADD CONSTRAINT "training_plans_purpose_check" CHECK (
  ("purpose" = 'GOAL' AND "goal_id" IS NOT NULL) OR
  ("purpose" = 'RUNNING_FITNESS' AND "goal_id" IS NULL)
);
ALTER TABLE "plan_drafts" DROP CONSTRAINT "plan_drafts_lifecycle_check";
ALTER TABLE "plan_drafts" ADD CONSTRAINT "plan_drafts_lifecycle_check" CHECK (
  "version" >= 0 AND "state" IN ('DRAFT', 'GENERATED', 'VALIDATED', 'APPROVED')
  AND ("state" = 'DRAFT' OR "content" IS NOT NULL)
  AND ("state" NOT IN ('VALIDATED', 'APPROVED') OR "purpose" = 'RUNNING_FITNESS' OR "validated_goal_updated_at" IS NOT NULL)
  AND ("base_revision_id" IS NULL OR "plan_id" IS NOT NULL)
);

-- Enforce equal purpose/goal even when a composite key contains NULL. These
-- values are immutable; a user creates another plan to choose another purpose.
CREATE FUNCTION "guard_plan_purpose"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent_goal UUID;
DECLARE parent_purpose "PlanPurpose";
BEGIN
  IF TG_OP = 'UPDATE' AND
    (NEW."purpose" IS DISTINCT FROM OLD."purpose" OR NEW."goal_id" IS DISTINCT FROM OLD."goal_id") THEN
    RAISE EXCEPTION 'Plan purpose and goal cannot be changed';
  END IF;
  IF TG_TABLE_NAME = 'plan_setups' THEN
    IF NEW."draft_id" IS NOT NULL THEN
      SELECT "goal_id", "purpose" INTO parent_goal, parent_purpose FROM "plan_drafts"
        WHERE "user_id" = NEW."user_id" AND "id" = NEW."draft_id";
      IF FOUND AND (parent_goal IS DISTINCT FROM NEW."goal_id" OR parent_purpose IS DISTINCT FROM NEW."purpose") THEN
        RAISE EXCEPTION 'Plan setup does not match its draft';
      END IF;
    END IF;
  ELSIF TG_TABLE_NAME = 'plan_drafts' THEN
    IF NEW."plan_id" IS NOT NULL THEN
      SELECT "goal_id", "purpose" INTO parent_goal, parent_purpose FROM "training_plans"
        WHERE "user_id" = NEW."user_id" AND "id" = NEW."plan_id";
      IF FOUND AND (parent_goal IS DISTINCT FROM NEW."goal_id" OR parent_purpose IS DISTINCT FROM NEW."purpose") THEN
        RAISE EXCEPTION 'Plan draft does not match its plan';
      END IF;
    END IF;
  ELSIF TG_TABLE_NAME = 'training_plans' THEN
    IF NEW."goal_assessment_id" IS NOT NULL THEN
      SELECT s."goal_id", s."purpose" INTO parent_goal, parent_purpose
      FROM "goal_assessments" a JOIN "plan_setups" s ON s."user_id" = a."user_id" AND s."id" = a."setup_id"
      WHERE a."user_id" = NEW."user_id" AND a."id" = NEW."goal_assessment_id";
      IF FOUND AND (parent_goal IS DISTINCT FROM NEW."goal_id" OR parent_purpose IS DISTINCT FROM NEW."purpose") THEN
        RAISE EXCEPTION 'Plan assessment does not match its purpose';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "plan_setups_purpose_guard" BEFORE INSERT OR UPDATE ON "plan_setups"
  FOR EACH ROW EXECUTE FUNCTION "guard_plan_purpose"();
CREATE TRIGGER "plan_drafts_purpose_guard" BEFORE INSERT OR UPDATE ON "plan_drafts"
  FOR EACH ROW EXECUTE FUNCTION "guard_plan_purpose"();
CREATE TRIGGER "training_plans_purpose_guard" BEFORE INSERT OR UPDATE ON "training_plans"
  FOR EACH ROW EXECUTE FUNCTION "guard_plan_purpose"();

CREATE FUNCTION "guard_plan_child_goal"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent_goal UUID;
BEGIN
  IF TG_TABLE_NAME = 'plan_revisions' THEN
    SELECT "goal_id" INTO parent_goal FROM "training_plans"
      WHERE "user_id" = NEW."user_id" AND "id" = NEW."plan_id";
  ELSE
    SELECT "goal_id" INTO parent_goal FROM "plan_drafts"
      WHERE "user_id" = NEW."user_id" AND "id" = NEW."draft_id";
  END IF;
  IF FOUND AND parent_goal IS DISTINCT FROM NEW."goal_id" THEN
    RAISE EXCEPTION 'Plan child does not match its parent goal';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "plan_revisions_goal_guard" BEFORE INSERT OR UPDATE ON "plan_revisions"
  FOR EACH ROW EXECUTE FUNCTION "guard_plan_child_goal"();
CREATE TRIGGER "plan_exchange_requests_goal_guard" BEFORE INSERT OR UPDATE ON "plan_exchange_requests"
  FOR EACH ROW EXECUTE FUNCTION "guard_plan_child_goal"();

COMMIT;
