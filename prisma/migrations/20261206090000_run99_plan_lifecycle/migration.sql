CREATE TYPE "PlanStatus" AS ENUM ('ACTIVE', 'COMPLETED', 'CANCELED');
ALTER TABLE "training_plans"
  ADD COLUMN "status" "PlanStatus" NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN "ended_at" TIMESTAMPTZ(6),
  ADD COLUMN "remote_cleanup_requested" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "remote_cleanup_finished_at" TIMESTAMPTZ(6),
  ADD COLUMN "remote_cleanup_error_code" VARCHAR(64),
  ADD CONSTRAINT "training_plans_lifecycle_check" CHECK (
    ("status" = 'ACTIVE' AND "ended_at" IS NULL AND NOT "remote_cleanup_requested") OR
    ("status" <> 'ACTIVE' AND "ended_at" IS NOT NULL)
  );
CREATE INDEX "training_plans_user_status_ended_idx" ON "training_plans" ("user_id", "status", "ended_at" DESC);

-- A terminal plan keeps its approved pointer and outcome, including across a stale application instance.
CREATE FUNCTION guard_terminal_training_plan() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'ACTIVE' AND
    (NEW.status IS DISTINCT FROM OLD.status OR NEW.current_revision_id IS DISTINCT FROM OLD.current_revision_id OR NEW.ended_at IS DISTINCT FROM OLD.ended_at)
  THEN RAISE EXCEPTION 'Terminal training plans are read-only'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER training_plans_terminal_guard BEFORE UPDATE ON "training_plans"
FOR EACH ROW EXECUTE FUNCTION guard_terminal_training_plan();
