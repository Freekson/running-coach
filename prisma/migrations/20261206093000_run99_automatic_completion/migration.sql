-- Completion is now derived from recorded workouts. A corrected result may reopen
-- COMPLETED, while CANCELED and all approved revision pointers remain immutable.
CREATE OR REPLACE FUNCTION guard_terminal_training_plan() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'ACTIVE' AND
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
