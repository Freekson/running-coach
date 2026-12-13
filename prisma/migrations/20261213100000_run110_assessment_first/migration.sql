CREATE TABLE "goal_assessments" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id" UUID NOT NULL,
  "goal_id" UUID NOT NULL,
  "policy_version" VARCHAR(32) NOT NULL,
  "status" VARCHAR(24) NOT NULL DEFAULT 'PENDING',
  "scheduled_date" DATE NOT NULL,
  "timezone" VARCHAR(100) NOT NULL,
  "definition" JSONB NOT NULL,
  "continuous_running" VARCHAR(16),
  "activity_id" UUID,
  "result" JSONB,
  "effort" VARCHAR(16),
  "discomfort" BOOLEAN,
  "stopped_early" BOOLEAN,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "goal_assessments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "goal_assessments_policy_check" CHECK ("policy_version" IN ('initial-assessment-v2')),
  CONSTRAINT "goal_assessments_status_check" CHECK ("status" IN ('PENDING', 'RECORDED', 'READY_TO_PLAN', 'SKIPPED', 'NO_DATA', 'CANCELED', 'PLAN_CREATED')),
  CONSTRAINT "goal_assessments_continuous_running_check" CHECK ("continuous_running" IS NULL OR "continuous_running" IN ('yes', 'no', 'unsure')),
  CONSTRAINT "goal_assessments_effort_check" CHECK ("effort" IS NULL OR "effort" IN ('easy', 'comfortable', 'hard')),
  CONSTRAINT "goal_assessments_user_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "goal_assessments_goal_owner_fkey" FOREIGN KEY ("user_id", "goal_id") REFERENCES "goals"("user_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE,
  CONSTRAINT "goal_assessments_activity_owner_fkey" FOREIGN KEY ("user_id", "activity_id") REFERENCES "activities"("user_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "goal_assessments_user_goal_key" ON "goal_assessments"("user_id", "goal_id");
CREATE UNIQUE INDEX "goal_assessments_user_id_key" ON "goal_assessments"("user_id", "id");
CREATE UNIQUE INDEX "goal_assessments_user_goal_id_key" ON "goal_assessments"("user_id", "goal_id", "id");
CREATE UNIQUE INDEX "goal_assessments_user_activity_key" ON "goal_assessments"("user_id", "activity_id");
CREATE INDEX "goal_assessments_user_status_date_idx" ON "goal_assessments"("user_id", "status", "scheduled_date");

ALTER TABLE "training_plans" ADD COLUMN "goal_assessment_id" UUID;
CREATE UNIQUE INDEX "training_plans_user_assessment_key" ON "training_plans"("user_id", "goal_assessment_id");
CREATE UNIQUE INDEX "training_plans_user_goal_assessment_key" ON "training_plans"("user_id", "goal_id", "goal_assessment_id");
ALTER TABLE "training_plans" ADD CONSTRAINT "training_plans_assessment_owner_fkey"
  FOREIGN KEY ("user_id", "goal_id", "goal_assessment_id")
  REFERENCES "goal_assessments"("user_id", "goal_id", "id")
  ON DELETE NO ACTION ON UPDATE CASCADE;
