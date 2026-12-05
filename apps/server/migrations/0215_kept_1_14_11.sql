-- Upstream Kept: 0180_region_for_dates_and_numbers.sql
-- A region for dates and numbers, apart from the language (#500). `region` is a BCP 47 region
-- subtag (`DE`); null is the language's usual region, which writes what Kept wrote before. The
-- list offered is @kept/shared REGIONS, checked by the API; the column checks only the shape.
ALTER TABLE "user_profiles" ADD COLUMN "region" text;--> statement-breakpoint
ALTER TABLE "user_profiles" ADD CONSTRAINT "user_profiles_region_chk" CHECK (region ~ '^([A-Z]{2}|[0-9]{3})$');--> statement-breakpoint
-- The person sets their own, as their language and units (0006's column grants).
GRANT UPDATE (region) ON public.user_profiles TO kept_app;--> statement-breakpoint
-- Mail goes out in the account's language, its dates and numbers for its region: the language with
-- the region after it (`en-DE`) when one is chosen, the profile locale as before otherwise. Every
-- reader of the answer takes the language from its first subtag (mail/messages.ts mailLocale).
-- Additive: the function's signature, owner and grants are unchanged.
CREATE OR REPLACE FUNCTION kept.mail_locale(p_email text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT CASE WHEN p.region IS NULL THEN p.locale
              ELSE split_part(replace(p.locale, '_', '-'), '-', 1) || '-' || p.region END
    FROM auth."user" u
    JOIN public.user_profiles p ON p.user_id = u.id
   WHERE lower(u.email) = lower(p_email)
   LIMIT 1
$$;
--> statement-breakpoint

-- Upstream Kept: 0181_location_icon.sql
ALTER TABLE "locations" ADD COLUMN "icon" text;--> statement-breakpoint
ALTER TABLE "locations" ADD CONSTRAINT "locations_icon_chk" CHECK (icon IS NULL OR (icon ~ '^(lucide|tabler|kept):[a-z0-9-]+$' AND char_length(icon) <= 80));
--> statement-breakpoint

-- Upstream Kept: 0182_location_icon_grant.sql
-- Custom SQL migration file, put your code below! --
-- #393: an icon for each location. Above (0181), drizzle's part: locations.icon and its CHECK
-- (an icon reference from the set types use, or NULL for the kind's icon). Below:
--   locations.icon is a setting like keep_room_photos: kept_app may update it (0006's column
--   grant), and the PATCH route lets owners and admins only (location.settings).
--   kept.deleted_locations() also answers the icon, so a deleted location keeps its look in the
--   owner's list. Its result type changes, so it is dropped and made again, with 0006's grants.
--   Additive: an older release reads the same function by name and ignores the extra column.
GRANT UPDATE (icon) ON public.locations TO kept_app;
--> statement-breakpoint
DROP FUNCTION kept.deleted_locations();
--> statement-breakpoint
CREATE FUNCTION kept.deleted_locations()
RETURNS TABLE (id uuid, name text, kind text, deleted_at timestamptz, purge_after timestamptz,
               icon text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT l.id, l.name, l.kind, l.deleted_at, l.purge_after, l.icon
    FROM public.locations l
   WHERE l.owner_account_id = kept.current_owner_account_id()
     AND l.deleted_at IS NOT NULL AND l.purge_after > now()
     AND (NOT l.require_2fa OR kept.current_mfa())
   ORDER BY l.deleted_at DESC
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION kept.deleted_locations() FROM PUBLIC, kept_system;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION kept.deleted_locations() TO kept_app;
--> statement-breakpoint

-- Upstream Kept: 0183_label_templates_printer_profiles.sql
CREATE TABLE "label_templates" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"owner_account_id" uuid NOT NULL,
	"name" text NOT NULL,
	"page_w" double precision NOT NULL,
	"page_h" double precision NOT NULL,
	"cols" integer NOT NULL,
	"rows" integer NOT NULL,
	"cell_w" double precision NOT NULL,
	"cell_h" double precision NOT NULL,
	"gap_x" double precision DEFAULT 0 NOT NULL,
	"gap_y" double precision DEFAULT 0 NOT NULL,
	"margin_top" double precision DEFAULT 0 NOT NULL,
	"margin_bottom" double precision DEFAULT 0 NOT NULL,
	"margin_left" double precision DEFAULT 0 NOT NULL,
	"margin_right" double precision DEFAULT 0 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	"change_seq" bigint,
	CONSTRAINT "label_templates_owner_id_uq" UNIQUE("owner_account_id","id"),
	CONSTRAINT "label_templates_name_chk" CHECK (char_length(name) BETWEEN 1 AND 80),
	CONSTRAINT "label_templates_page_chk" CHECK (page_w >= 20 AND page_w <= 1000 AND page_h >= 20 AND page_h <= 1000),
	CONSTRAINT "label_templates_cells_chk" CHECK (cols BETWEEN 1 AND 50 AND rows BETWEEN 1 AND 100 AND cols * rows <= 200),
	CONSTRAINT "label_templates_cell_chk" CHECK (cell_w >= 5 AND cell_w <= 1000 AND cell_h >= 5 AND cell_h <= 1000),
	CONSTRAINT "label_templates_space_chk" CHECK (gap_x >= 0 AND gap_x <= 200 AND gap_y >= 0 AND gap_y <= 200 AND margin_top >= 0 AND margin_top <= 200
          AND margin_bottom >= 0 AND margin_bottom <= 200 AND margin_left >= 0 AND margin_left <= 200
          AND margin_right >= 0 AND margin_right <= 200)
);
--> statement-breakpoint
CREATE TABLE "printer_profiles" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"owner_account_id" uuid NOT NULL,
	"name" text NOT NULL,
	"offset_x" double precision DEFAULT 0 NOT NULL,
	"offset_y" double precision DEFAULT 0 NOT NULL,
	"scale_x" double precision DEFAULT 100 NOT NULL,
	"scale_y" double precision DEFAULT 100 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	"change_seq" bigint,
	CONSTRAINT "printer_profiles_owner_id_uq" UNIQUE("owner_account_id","id"),
	CONSTRAINT "printer_profiles_name_chk" CHECK (char_length(name) BETWEEN 1 AND 80),
	CONSTRAINT "printer_profiles_offset_chk" CHECK (offset_x >= -20 AND offset_x <= 20 AND offset_y >= -20 AND offset_y <= 20),
	CONSTRAINT "printer_profiles_scale_chk" CHECK (scale_x >= 90 AND scale_x <= 110 AND scale_y >= 90 AND scale_y <= 110)
);
--> statement-breakpoint
ALTER TABLE "label_templates" ADD CONSTRAINT "label_templates_owner_account_id_owner_accounts_id_fk" FOREIGN KEY ("owner_account_id") REFERENCES "public"."owner_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "printer_profiles" ADD CONSTRAINT "printer_profiles_owner_account_id_owner_accounts_id_fk" FOREIGN KEY ("owner_account_id") REFERENCES "public"."owner_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "label_templates_owner_idx" ON "label_templates" USING btree ("owner_account_id");--> statement-breakpoint
CREATE INDEX "printer_profiles_owner_idx" ON "printer_profiles" USING btree ("owner_account_id");
--> statement-breakpoint

-- Upstream Kept: 0184_label_templates_printer_profiles_rls.sql
-- Custom SQL migration file, put your code below! --
-- Sheet templates and printer profiles (#389). Above, in 0183, drizzle's part: `label_templates`
-- (an account's own label sheets) and `printer_profiles` (a printer's calibration, offset and
-- scale). Both belong to an owner account, as its registries do (0014), because a household's
-- sheets and printer serve every location of it. Below, row-level security:
--   - read by whoever sees a location of the account;
--   - made and changed by whoever may print labels in one (owners, admins and members,
--     `labels.use`: a member who prints tunes the printer after a test page);
--   - deleted by the account's owners and admins, as its other registries.
--   - their audit rows (account-level) written by whoever may write them and read by the
--     account's admins, as the other registries' rows (0070's insert and 0056's select policies).
-- The routes check the same roles (labels/sheets.ts); src/labels/sheets.test.ts tests them, and
-- test/leak-capture.ts fills the tables.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['label_templates', 'printer_profiles'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY owner_all ON public.%I FOR ALL TO kept_owner USING (true) WITH CHECK (true)',
      t);
    EXECUTE format('REVOKE UPDATE ON public.%I FROM kept_app, kept_system', t);
    EXECUTE format('CREATE TRIGGER touch_row BEFORE INSERT OR UPDATE ON public.%I
                      FOR EACH ROW EXECUTE FUNCTION kept.touch_row()', t);
    EXECUTE format($p$
      CREATE POLICY app_select ON public.%I FOR SELECT TO kept_app
        USING (owner_account_id IN (SELECT kept.visible_account_ids()))$p$, t);
    EXECUTE format($p$
      CREATE POLICY app_insert ON public.%I FOR INSERT TO kept_app
        WITH CHECK (owner_account_id IN (SELECT kept.writable_account_ids())
                    AND created_by = (SELECT kept.current_user_id()))$p$, t);
    EXECUTE format($p$
      CREATE POLICY app_update ON public.%I FOR UPDATE TO kept_app
        USING (owner_account_id IN (SELECT kept.writable_account_ids()))
        WITH CHECK (owner_account_id IN (SELECT kept.writable_account_ids()))$p$, t);
    EXECUTE format($p$
      CREATE POLICY app_delete ON public.%I FOR DELETE TO kept_app
        USING (owner_account_id IN (SELECT kept.admin_account_ids()))$p$, t);
  END LOOP;
END $$;
--> statement-breakpoint
-- Never the id, the account or who made it.
GRANT UPDATE (name, page_w, page_h, cols, rows, cell_w, cell_h, gap_x, gap_y, margin_top,
              margin_bottom, margin_left, margin_right, updated_at, row_version)
  ON public.label_templates TO kept_app;
--> statement-breakpoint
GRANT UPDATE (name, offset_x, offset_y, scale_x, scale_y, updated_at, row_version)
  ON public.printer_profiles TO kept_app;
--> statement-breakpoint
-- Their audit rows are the account's (location_id NULL), written by whoever may write them: the
-- members' entity types of 0070's policy gain `label_template` and `printer_profile`. Otherwise
-- the policy is 0070's, unchanged.
DROP POLICY app_insert ON public.audit_events;
--> statement-breakpoint
CREATE POLICY app_insert ON public.audit_events FOR INSERT TO kept_app
  WITH CHECK (
    ((actor_type = 'user'
      AND actor_id = (SELECT kept.current_user_id())
      AND (SELECT kept.current_token_id()) IS NULL)
     OR (actor_type = 'token'
         AND actor_id = (SELECT kept.current_token_id())
         AND (SELECT kept.current_user_id()) IS NOT NULL))
    AND (
      (location_id IN (SELECT kept.visible_location_ids())
       AND (owner_account_id IS NULL
            OR owner_account_id = (SELECT l.owner_account_id FROM public.locations l
                                    WHERE l.id = audit_events.location_id)))
      OR (location_id IS NULL
          AND owner_account_id = (SELECT kept.current_owner_account_id()))
      OR (location_id IS NULL AND owner_account_id IS NULL
          AND (SELECT kept.is_instance_admin()))
      OR (location_id IS NULL
          AND entity_type = ANY (ARRAY['type', 'type_field', 'place_kind', 'brand', 'vendor',
                                       'person', 'tag', 'label_template', 'printer_profile'])
          AND owner_account_id IN (SELECT kept.writable_account_ids()))
      OR (location_id IS NULL
          AND entity_type = ANY (ARRAY['template', 'fx_rate'])
          AND owner_account_id IN (SELECT kept.admin_account_ids()))
    )
  );
--> statement-breakpoint
-- And the account's admins read them, as the other registries' account-level rows: 0056's
-- `app_select` with the two entity types added, otherwise unchanged.
DROP POLICY app_select ON public.audit_events;
--> statement-breakpoint
CREATE POLICY app_select ON public.audit_events FOR SELECT TO kept_app
  USING (
    location_id IN (SELECT kept.visible_location_ids())
    OR (location_id IS NULL
        AND owner_account_id = (SELECT kept.current_owner_account_id()))
    OR (location_id IS NULL
        AND entity_type = ANY (ARRAY['type', 'type_field', 'place_kind', 'brand', 'vendor',
                                     'person', 'tag', 'template', 'fx_rate', 'label_template',
                                     'printer_profile'])
        AND owner_account_id IN (SELECT kept.admin_account_ids()))
  );
--> statement-breakpoint

-- Upstream Kept: 0185_place_template_pictures.sql
ALTER TABLE "attachments" DROP CONSTRAINT "attachments_one_subject_chk";--> statement-breakpoint
ALTER TABLE "templates" ADD COLUMN "product_url" text;--> statement-breakpoint
ALTER TABLE "templates" ADD COLUMN "outer_size" jsonb;--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "place_template_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "attachments_place_template_uq" ON "attachments" USING btree ("place_template_id") WHERE place_template_id IS NOT NULL;--> statement-breakpoint
ALTER TABLE "templates" ADD CONSTRAINT "templates_product_url_chk" CHECK (product_url IS NULL OR (product_url ~ '^https?://' AND char_length(product_url) <= 2000));--> statement-breakpoint
ALTER TABLE "templates" ADD CONSTRAINT "templates_outer_size_chk" CHECK (outer_size IS NULL OR jsonb_typeof(outer_size) = 'object');--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_place_template_photo_chk" CHECK (place_template_id IS NULL OR role = 'photo');--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_one_subject_chk" CHECK (num_nonnulls(thing_id, place_id, purchase_id, meter_reading_id, warranty_id, claim_id,
                       loan_id, incident_id, valuation_id, service_record_id,
                       expiring_document_id, fuel_entry_id, condition_room_id,
                       floor_plan_id, place_template_id) <= 1);--> statement-breakpoint
-- A furniture template's picture (#432, 1.14.9). The template is account-level (shared into
-- locations, 0038); its picture is an ordinary photo attachment whose file is in one of the
-- locations the template is shared with, so the file keeps its location's storage, dedupe,
-- derivatives, purge and export. One per template (the unique index above); a photo only (the
-- CHECK). Furniture made from the template shows it until it has a photo of its own; it is
-- referenced from the template, never copied per piece.
--
-- The template's admins set it through the template's own routes (templates/place-templates.ts,
-- an account-level `template.update`); the generic attachment routes never read or change one.
-- Deleting the template deletes its picture's attachment; unsharing the picture's location
-- removes it too (place-templates.ts shareWith). The file is then an orphan the purge takes,
-- unless an undoable event still names it (0107's hold).
--
-- Rolling back to the preceding upstream release keeps the data, with two visible differences until the upgrade comes
-- back: a template's picture lists among its location's own documents there (that release's
-- "no subject" test doesn't know place_template_id), and a place template whose compartment
-- names use {parent} or {parent_name} is left out of its lists (that release refuses those
-- names). Product links and outer sizes are columns it ignores.
ALTER TABLE public.attachments ADD CONSTRAINT attachments_place_template_fk
  FOREIGN KEY (place_template_id) REFERENCES public.templates (id) ON DELETE CASCADE;
--> statement-breakpoint
-- D177 for the picture, whoever writes it (the template's routes, an undo, an import): its file is
-- in a location the template is shared with, and the caller administers every location the
-- template is shared with (the right to change the template, templates/service.ts EDITABLE).
-- Read as the caller. A row written with no caller (the owner's migrations and fixtures) is let
-- through: kept_app always has one, and its RLS refuses an attachment otherwise.
CREATE FUNCTION kept.guard_attachment_place_template() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.place_template_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.template_locations tl
                  WHERE tl.template_id = NEW.place_template_id
                    AND tl.location_id = NEW.location_id) THEN
    RAISE EXCEPTION 'a template''s picture is in a location the template is shared with'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'attachments_place_template';
  END IF;
  IF kept.current_user_id() IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.templates t
        WHERE t.id = NEW.place_template_id
          AND t.owner_account_id IN (SELECT kept.admin_account_ids())
          AND NOT EXISTS (SELECT 1 FROM public.template_locations tl
                           WHERE tl.template_id = t.id
                             AND tl.location_id NOT IN (SELECT kept.admin_location_ids()))) THEN
    RAISE EXCEPTION 'only admins of every location a template is shared with change its picture'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'attachments_place_template';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER attachments_guard_place_template BEFORE INSERT ON public.attachments
  FOR EACH ROW EXECUTE FUNCTION kept.guard_attachment_place_template();
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION kept.guard_attachment_place_template() FROM PUBLIC, kept_app, kept_system;
--> statement-breakpoint
-- The pictures of these templates, to sign their thumbnails: only while the picture's location is
-- one the template is shared with, and only for a place template shared with a location the
-- caller can see. A viewer there sees the picture on furniture made from it (not the template
-- itself: 0038 shows templates to members and up). Read as the definer because the file is in one
-- location and the template may be shared with others whose members can't read that location's
-- files.
CREATE FUNCTION kept.place_template_pictures(p_template_ids uuid[])
RETURNS TABLE (template_id uuid, file_id uuid, location_id uuid, mime text, thumb_key text,
               display_key text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT a.place_template_id, f.id, a.location_id, f.mime, th.storage_key, di.storage_key
    FROM public.attachments a
    JOIN public.templates t ON t.id = a.place_template_id
    JOIN public.files f ON f.id = a.file_id AND f.location_id = a.location_id
    LEFT JOIN public.file_derivatives th ON th.file_id = f.id AND th.variant = 'thumb'
    LEFT JOIN public.file_derivatives di ON di.file_id = f.id AND di.variant = 'display'
   WHERE a.place_template_id = ANY (p_template_ids)
     AND t.archived_at IS NULL AND t.applies_to = 'place'
     AND EXISTS (SELECT 1 FROM public.template_locations tl
                  WHERE tl.template_id = t.id AND tl.location_id = a.location_id)
     AND EXISTS (SELECT 1 FROM public.template_locations tl
                  WHERE tl.template_id = t.id
                    AND tl.location_id IN (SELECT kept.visible_location_ids()))
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION kept.place_template_pictures(uuid[]) FROM PUBLIC, kept_system;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION kept.place_template_pictures(uuid[]) TO kept_app;
--> statement-breakpoint
-- A place template's product link and outer size (#432): columns, not payload keys, because the
-- release before reads a place template's payload strictly and would leave such a template out.
GRANT UPDATE (product_url, outer_size) ON public.templates TO kept_app;
--> statement-breakpoint

-- Upstream Kept: 0186_real_sizes.sql
ALTER TABLE "places" ADD COLUMN "size" jsonb;--> statement-breakpoint
ALTER TABLE "things" ADD COLUMN "size" jsonb;--> statement-breakpoint
ALTER TABLE "places" ADD CONSTRAINT "places_size_chk" CHECK (size IS NULL OR jsonb_typeof(size) = 'object');--> statement-breakpoint
ALTER TABLE "things" ADD CONSTRAINT "things_size_chk" CHECK (size IS NULL OR jsonb_typeof(size) = 'object');--> statement-breakpoint
-- Real sizes (#484, 1.14.9; packages/shared sizes.ts). `{outside?, inside?}`, each `{w, d, h}` in
-- whole millimetres, checked by the API: a thing's outside as it stands and, when it holds things,
-- its inside; a place's inside and, for furniture, its outside, from which its compartments' insides
-- come. Additive: the release before never reads or writes the columns. The columns follow their
-- rows' RLS; people edit them as any other field (0006's column grants).
GRANT UPDATE (size) ON public.things TO kept_app;--> statement-breakpoint
GRANT UPDATE (size) ON public.places TO kept_app;
--> statement-breakpoint
-- kept.share_link_contents() (0127) had a variable called `size` (its page size), which the new
-- columns made ambiguous in its queries over things and places ("column reference "size" is
-- ambiguous"): every share link page would answer 500. The same function, its variable renamed
-- `per_page`; nothing else changes (owner, grants, and still no size column read: a share link
-- shows only its public fields, kept.share_thing_json()).
CREATE OR REPLACE FUNCTION kept.share_link_contents(p_link uuid, p_page integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public AS $$
DECLARE
  l public.share_links%ROWTYPE;
  f jsonb;
  subject jsonb;
  ids uuid[];
  in_places uuid[];
  roots uuid[];
  types uuid[];
  tags uuid[];
  total integer;
  items jsonb;
  page integer := greatest(coalesce(p_page, 0), 0);
  per_page constant integer := 60;
  cap constant integer := 1200;
BEGIN
  SELECT * INTO l FROM public.share_links s WHERE s.id = p_link;
  IF l.id IS NULL THEN
    RETURN NULL;
  END IF;

  IF l.scope_type = 'thing' THEN
    SELECT kept.share_thing_json(t) INTO subject FROM public.things t
     WHERE t.id = l.thing_id AND t.location_id = l.location_id AND t.deleted_at IS NULL;
    IF subject IS NULL THEN
      RETURN NULL;
    END IF;
    WITH RECURSIVE inside(id) AS (
      SELECT x.id FROM public.things x WHERE x.container_id = l.thing_id
      UNION
      SELECT x.id FROM public.things x JOIN inside i ON x.container_id = i.id
    )
    SELECT array_agg(i.id) INTO ids FROM inside i;
  ELSIF l.scope_type = 'place' THEN
    SELECT jsonb_build_object('name', p.name, 'isUnplaced', p.is_unplaced,
                              'path', kept.share_path(p.parent_id, NULL))
      INTO subject FROM public.places p
     WHERE p.id = l.place_id AND p.location_id = l.location_id AND p.deleted_at IS NULL;
    IF subject IS NULL THEN
      RETURN NULL;
    END IF;
    WITH RECURSIVE sub(id) AS (
      SELECT l.place_id
      UNION
      SELECT c.id FROM public.places c JOIN sub ON c.parent_id = sub.id WHERE c.deleted_at IS NULL
    ),
    inside(id) AS (
      SELECT x.id FROM public.things x WHERE x.place_id IN (SELECT s.id FROM sub s)
      UNION
      SELECT x.id FROM public.things x JOIN inside i ON x.container_id = i.id
    )
    SELECT array_agg(i.id) INTO ids FROM inside i;
  ELSE
    -- A filtered list (@kept/shared ShareView): the words as the search matches them (`tsq`,
    -- made by the server from @kept/shared tsQuery()), and places, types and tags, each "any of"
    -- or "none of" (`not`). A thing with no type or tag is "none of" any.
    f := l.filter;
    roots := ARRAY(SELECT jsonb_array_elements_text(coalesce(f->'filters'->'place', '[]'))::uuid);
    types := ARRAY(SELECT jsonb_array_elements_text(coalesce(f->'filters'->'type', '[]'))::uuid);
    tags := ARRAY(SELECT jsonb_array_elements_text(coalesce(f->'filters'->'tag', '[]'))::uuid);
    IF cardinality(roots) > 0 THEN
      WITH RECURSIVE sub(id) AS (
        SELECT pl.id FROM public.places pl
         WHERE pl.id = ANY (roots) AND pl.location_id = l.location_id
        UNION
        SELECT c.id FROM public.places c JOIN sub ON c.parent_id = sub.id
      ),
      inside(id) AS (
        SELECT x.id FROM public.things x
         WHERE x.location_id = l.location_id
           AND (x.place_id IN (SELECT s.id FROM sub s) OR x.container_id = ANY (roots))
        UNION
        SELECT x.id FROM public.things x JOIN inside i ON x.container_id = i.id
      )
      SELECT coalesce(array_agg(i.id), ARRAY[]::uuid[]) INTO in_places FROM inside i;
    END IF;
    SELECT array_agg(t.id) INTO ids FROM public.things t
     WHERE t.location_id = l.location_id AND t.deleted_at IS NULL
       AND (f->>'tsq' IS NULL OR t.search_tsv @@ to_tsquery('simple', f->>'tsq'))
       AND (cardinality(roots) = 0
            OR (t.id = ANY (in_places)) <> coalesce(f->'not' ? 'place', false))
       AND (cardinality(types) = 0
            OR coalesce(t.type_id = ANY (types), false) <> coalesce(f->'not' ? 'type', false))
       AND (cardinality(tags) = 0
            OR EXISTS (SELECT 1 FROM public.thing_tags g
                        WHERE g.thing_id = t.id AND g.tag_id = ANY (tags))
               <> coalesce(f->'not' ? 'tag', false));
  END IF;

  ids := coalesce(ids, ARRAY[]::uuid[]);
  SELECT count(*)::integer INTO total FROM public.things t
   WHERE t.id = ANY (ids) AND t.location_id = l.location_id AND t.deleted_at IS NULL
     AND t.review_state = 'confirmed' AND t.lifecycle = 'in_use';
  IF page * per_page >= cap THEN
    items := '[]'::jsonb;
  ELSE
    SELECT coalesce(jsonb_agg(kept.share_thing_json(x.t) ORDER BY x.n), '[]'::jsonb) INTO items
      FROM (SELECT t, row_number() OVER (ORDER BY lower(coalesce(t.name, '')) COLLATE "und-x-icu",
                                                  t.id) AS n
              FROM public.things t
             WHERE t.id = ANY (ids) AND t.location_id = l.location_id AND t.deleted_at IS NULL
               AND t.review_state = 'confirmed' AND t.lifecycle = 'in_use'
             ORDER BY lower(coalesce(t.name, '')) COLLATE "und-x-icu", t.id
             OFFSET page * per_page LIMIT least(per_page, cap - page * per_page)) x;
  END IF;
  RETURN jsonb_build_object(
    'scope', l.scope_type,
    'title', l.title,
    'subject', subject,
    'total', total,
    'page', page,
    'pageSize', per_page,
    'cap', cap,
    'items', items,
    'expiresAt', l.expires_at);
END $$;
