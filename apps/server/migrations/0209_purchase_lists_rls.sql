-- The purchase list shares its location's inventory permissions. Each membership is
-- enforced by both location-scoped foreign keys. Runtime roles cannot move these rows.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['purchase_projects', 'purchase_wishes', 'purchase_wish_projects'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM kept_system', t);
    EXECUTE format('REVOKE UPDATE, DELETE ON public.%I FROM kept_app', t);
    EXECUTE format(
      'CREATE POLICY owner_all ON public.%I FOR ALL TO kept_owner USING (true) WITH CHECK (true)', t);
    EXECUTE format(
      'CREATE POLICY app_select ON public.%I FOR SELECT TO kept_app
         USING (location_id IN (SELECT kept.visible_location_ids()))', t);
  END LOOP;
END $$;
--> statement-breakpoint
CREATE POLICY app_insert ON public.purchase_projects FOR INSERT TO kept_app
  WITH CHECK (location_id IN (SELECT kept.writable_location_ids())
              AND created_by = (SELECT kept.current_user_id()));
--> statement-breakpoint
CREATE POLICY app_insert ON public.purchase_wishes FOR INSERT TO kept_app
  WITH CHECK (location_id IN (SELECT kept.writable_location_ids())
              AND created_by = (SELECT kept.current_user_id())
              AND purchased_on IS NULL AND thing_id IS NULL);
--> statement-breakpoint
CREATE POLICY app_update ON public.purchase_wishes FOR UPDATE TO kept_app
  USING (location_id IN (SELECT kept.writable_location_ids()))
  WITH CHECK (location_id IN (SELECT kept.writable_location_ids()));
--> statement-breakpoint
GRANT UPDATE (name, part_number, quantity, purchased_on, thing_id) ON public.purchase_wishes TO kept_app;
--> statement-breakpoint
CREATE TRIGGER touch_row BEFORE INSERT OR UPDATE ON public.purchase_wishes
  FOR EACH ROW EXECUTE FUNCTION kept.touch_row();
--> statement-breakpoint
CREATE POLICY app_insert ON public.purchase_wish_projects FOR INSERT TO kept_app
  WITH CHECK (location_id IN (SELECT kept.writable_location_ids()));
--> statement-breakpoint
CREATE POLICY app_delete ON public.purchase_wish_projects FOR DELETE TO kept_app
  USING (location_id IN (SELECT kept.writable_location_ids()));
--> statement-breakpoint
GRANT DELETE ON public.purchase_wish_projects TO kept_app;
