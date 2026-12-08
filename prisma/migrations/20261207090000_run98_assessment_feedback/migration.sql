-- Additive owner-scoped feedback and refinement acknowledgements. No history rewrite.
CREATE TABLE "workout_feedback" (
  "user_id" UUID NOT NULL,
  "plan_id" UUID NOT NULL,
  "workout_id" UUID NOT NULL,
  "activity_id" UUID NOT NULL,
  "effort" VARCHAR(24),
  "discomfort" BOOLEAN,
  "stopped_early" BOOLEAN,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "workout_feedback_pkey" PRIMARY KEY ("user_id", "workout_id", "activity_id"),
  CONSTRAINT "workout_feedback_effort_check" CHECK ("effort" IS NULL OR "effort" IN ('easy', 'comfortable', 'hard')),
  CONSTRAINT "workout_feedback_workout_owner_fkey" FOREIGN KEY ("user_id", "plan_id", "workout_id") REFERENCES "planned_workouts"("user_id", "plan_id", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "workout_feedback_activity_owner_fkey" FOREIGN KEY ("user_id", "activity_id") REFERENCES "activities"("user_id", "id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "workout_feedback_user_plan_idx" ON "workout_feedback" ("user_id", "plan_id");

CREATE TABLE "plan_refinement_states" (
  "user_id" UUID NOT NULL,
  "plan_id" UUID NOT NULL,
  "evidence_key" VARCHAR(64) NOT NULL,
  "acknowledged_activity_ids" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "plan_refinement_states_pkey" PRIMARY KEY ("user_id", "plan_id"),
  CONSTRAINT "plan_refinement_states_evidence_key_check" CHECK ("evidence_key" ~ '^[a-f0-9]{64}$'),
  CONSTRAINT "plan_refinement_states_evidence_bound_check" CHECK (cardinality("acknowledged_activity_ids") <= 200),
  CONSTRAINT "plan_refinement_states_plan_owner_fkey" FOREIGN KEY ("user_id", "plan_id") REFERENCES "training_plans"("user_id", "id") ON DELETE CASCADE ON UPDATE CASCADE
);
