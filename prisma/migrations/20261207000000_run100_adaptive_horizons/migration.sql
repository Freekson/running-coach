ALTER TABLE goals ADD COLUMN duration_weeks INTEGER;
ALTER TABLE goals ADD CONSTRAINT goals_duration_weeks_check CHECK (duration_weeks IS NULL OR duration_weeks BETWEEN 2 AND 104);
ALTER TABLE plan_drafts ADD COLUMN event_date DATE;
ALTER TABLE training_plans ADD COLUMN completion_source VARCHAR(16);
ALTER TABLE training_plans ADD CONSTRAINT training_plans_completion_source_check CHECK (completion_source IS NULL OR completion_source IN ('AUTO', 'USER'));
UPDATE training_plans SET completion_source = 'AUTO' WHERE status = 'COMPLETED';
-- Legacy consistency goals require owner review of the new duration; no data is reinterpreted.
ALTER TABLE plan_exchange_requests DROP CONSTRAINT plan_exchange_requests_schema_version_check;
ALTER TABLE plan_exchange_requests ADD CONSTRAINT plan_exchange_requests_schema_version_check CHECK (schema_version IN (1, 2));
ALTER TABLE plan_revisions DROP CONSTRAINT plan_revisions_snapshot_check;
ALTER TABLE plan_revisions ADD CONSTRAINT plan_revisions_snapshot_check CHECK (
  jsonb_typeof(snapshot) = 'object' AND snapshot->>'schemaVersion' IN ('1', '2')
);
