-- Explicit self-report only. Legacy BEGINNER defaults do not establish novice status.
ALTER TABLE "athlete_profiles" ADD COLUMN "running_background" VARCHAR(32);
ALTER TABLE "athlete_profiles" ADD CONSTRAINT "athlete_profiles_running_background_check"
CHECK ("running_background" IS NULL OR "running_background" IN
  ('new_runner', 'returning_runner', 'currently_training', 'unknown'));
