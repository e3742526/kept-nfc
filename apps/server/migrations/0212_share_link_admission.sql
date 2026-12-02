-- Check that a link can open before the HTTP route allocates an auth limiter row.
-- Only the system role can ask, and the admission check returns no link details.
CREATE FUNCTION kept.share_link_active_id(p_token_hash text) RETURNS uuid
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT s.id FROM public.share_links s
   WHERE s.token_hash = p_token_hash AND p_token_hash ~ '^[0-9a-f]{64}$'
     AND s.revoked_at IS NULL AND s.expires_at > now()
     AND kept.share_link_backed(s.id)
     AND CASE s.scope_type
       WHEN 'thing' THEN EXISTS (SELECT 1 FROM public.things t
         WHERE t.id = s.thing_id AND t.location_id = s.location_id AND t.deleted_at IS NULL)
       WHEN 'place' THEN EXISTS (SELECT 1 FROM public.places p
         WHERE p.id = s.place_id AND p.location_id = s.location_id AND p.deleted_at IS NULL)
       ELSE true
     END
$$;
--> statement-breakpoint
CREATE FUNCTION kept.share_link_is_active(p_token_hash text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT kept.share_link_active_id(p_token_hash) IS NOT NULL
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION kept.share_link_active_id(text), kept.share_link_is_active(text)
  FROM PUBLIC, kept_app, kept_system;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION kept.share_link_is_active(text) TO kept_system;
--> statement-breakpoint
-- The open still checks access in its own transaction and counts only first-page views.
CREATE OR REPLACE FUNCTION kept.share_link_open(p_token_hash text, p_page integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  link_id uuid := kept.share_link_active_id(p_token_hash);
  out jsonb;
BEGIN
  IF link_id IS NULL THEN
    RETURN NULL;
  END IF;
  out := kept.share_link_contents(link_id, p_page);
  IF out IS NOT NULL AND coalesce(p_page, 0) = 0 THEN
    UPDATE public.share_links s SET views = s.views + 1, last_viewed_at = now() WHERE s.id = link_id;
  END IF;
  RETURN out;
END $$;
