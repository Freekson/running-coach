-- Keep all assessment rows and owner-scoped foreign keys intact.
-- Existing one-per-goal data necessarily satisfies the narrower constraint.
DROP INDEX "goal_assessments_user_goal_key";
CREATE INDEX "goal_assessments_user_id_goal_id_created_at_idx"
  ON "goal_assessments"("user_id", "goal_id", "created_at" DESC);
CREATE UNIQUE INDEX "goal_assessments_one_current_per_goal"
  ON "goal_assessments"("user_id", "goal_id")
  WHERE "status" IN ('PENDING', 'NO_DATA', 'RECORDED', 'READY_TO_PLAN');
