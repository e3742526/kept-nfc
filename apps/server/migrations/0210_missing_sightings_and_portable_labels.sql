ALTER TABLE "short_ids" ADD COLUMN "imported_label_ref" text;--> statement-breakpoint
ALTER TABLE "things" ADD COLUMN "location_uncertain_since" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "short_ids_imported_label_ref_idx" ON "short_ids" USING btree ("imported_label_ref");--> statement-breakpoint
ALTER TABLE "short_ids" ADD CONSTRAINT "short_ids_imported_label_ref_chk" CHECK (imported_label_ref IS NULL OR imported_label_ref ~ '^[A-Z]{3}-[0-9A-Z]{4}-[0-9]{4}(-[0-9a-f]{12})?$');
--> statement-breakpoint
-- Freeze the best available timestamp for existing missing items. Later unrelated edits
-- must not move this replay watermark or make a valid queued sighting look older.
CREATE OR REPLACE TRIGGER touch_row BEFORE INSERT OR UPDATE ON public.things
  FOR EACH ROW EXECUTE FUNCTION kept.touch_row('place_path,search_tsv,location_uncertain_since',
                                               'last_seen_at,cover_file_id,meter_version,state_version');
--> statement-breakpoint
UPDATE public.things SET location_uncertain_since = updated_at WHERE location_uncertain;
--> statement-breakpoint
-- Track when the missing state starts, including writes made by older servers and bulk actions.
CREATE FUNCTION kept.stamp_thing_missing() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT NEW.location_uncertain THEN
    NEW.location_uncertain_since := NULL;
  ELSIF TG_OP = 'INSERT' THEN
    NEW.location_uncertain_since := statement_timestamp();
  ELSIF NOT OLD.location_uncertain THEN
    NEW.location_uncertain_since := statement_timestamp();
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER stamp_thing_missing BEFORE INSERT OR UPDATE OF location_uncertain ON public.things
  FOR EACH ROW EXECUTE FUNCTION kept.stamp_thing_missing();
--> statement-breakpoint
GRANT UPDATE (location_uncertain_since) ON public.things TO kept_app;
--> statement-breakpoint
-- Use the existing import authorization and target checks before restoring printable identity.
-- This door may only stamp a row that this call itself just adopted.
CREATE FUNCTION kept.adopt_portable_label(p_run uuid, p_code character(6), p_state text,
                                         p_thing uuid, p_place uuid, p_primary boolean,
                                         p_claimed_at timestamptz, p_label_ref text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT kept.adopt_short_code(p_run, p_code, p_state, p_thing, p_place) THEN
    RETURN false;
  END IF;
  -- Archives are sorted by code, so an assigned numbered label can precede the primary code.
  IF p_state = 'assigned' AND p_primary THEN
    UPDATE public.short_ids SET is_primary = false
     WHERE code <> p_code AND state = 'assigned' AND is_primary
       AND (thing_id = p_thing OR place_id = p_place);
  END IF;
  IF p_claimed_at IS NOT NULL OR p_label_ref IS NOT NULL OR p_primary IS NOT NULL THEN
    UPDATE public.short_ids
       SET claimed_at = p_claimed_at, imported_label_ref = p_label_ref,
           is_primary = CASE WHEN p_state = 'assigned' THEN coalesce(p_primary, is_primary)
                             ELSE is_primary END
     WHERE code = p_code;
  END IF;
  RETURN true;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION kept.adopt_portable_label(uuid, character, text, uuid, uuid, boolean, timestamptz, text)
  FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION kept.adopt_portable_label(uuid, character, text, uuid, uuid, boolean, timestamptz, text)
  TO kept_app;
