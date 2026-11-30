-- These related rows change the offline representation without editing the thing itself.
-- Use the same change-only state version as the loan and claim triggers (0051).
CREATE FUNCTION kept.touch_snapshot_borrower() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  UPDATE public.things t SET state_version = t.state_version + 1
   WHERE t.deleted_at IS NULL
     AND EXISTS (SELECT 1 FROM public.loans l
                  WHERE l.thing_id = t.id AND l.person_id = NEW.id AND l.returned_at IS NULL);
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION kept.touch_snapshot_borrower() FROM PUBLIC, kept_app, kept_system;
--> statement-breakpoint
CREATE TRIGGER people_snapshot_name AFTER UPDATE OF display_name ON public.people
  FOR EACH ROW WHEN (OLD.display_name IS DISTINCT FROM NEW.display_name)
  EXECUTE FUNCTION kept.touch_snapshot_borrower();
--> statement-breakpoint
CREATE FUNCTION kept.touch_snapshot_holders() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  old_holder uuid;
  new_holder uuid;
BEGIN
  IF TG_OP <> 'INSERT' AND OLD.deleted_at IS NULL THEN
    old_holder := OLD.container_id;
  END IF;
  IF TG_OP <> 'DELETE' AND NEW.deleted_at IS NULL THEN
    new_holder := NEW.container_id;
  END IF;
  IF old_holder IS NOT DISTINCT FROM new_holder THEN
    RETURN NULL;
  END IF;

  -- Always advance a changed holder. Checking for the last child here could miss
  -- two concurrent removals that each still see the other transaction's child.
  UPDATE public.things t SET state_version = t.state_version + 1
   WHERE t.id IN (old_holder, new_holder) AND t.deleted_at IS NULL;
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION kept.touch_snapshot_holders() FROM PUBLIC, kept_app, kept_system;
--> statement-breakpoint
CREATE TRIGGER things_snapshot_holders
  AFTER INSERT OR DELETE OR UPDATE OF container_id, deleted_at ON public.things
  FOR EACH ROW EXECUTE FUNCTION kept.touch_snapshot_holders();
