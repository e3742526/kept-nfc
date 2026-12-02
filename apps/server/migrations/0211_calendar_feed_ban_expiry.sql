-- Expired temporary bans no longer suspend calendar feeds.
CREATE OR REPLACE FUNCTION kept.calendar_feed_user(p_token_hash text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  f public.calendar_feeds%ROWTYPE;
BEGIN
  SELECT * INTO f FROM public.calendar_feeds x
   WHERE x.token_hash = p_token_hash AND p_token_hash ~ '^[0-9a-f]{64}$' AND x.revoked_at IS NULL;
  IF f.id IS NULL
     OR EXISTS (SELECT 1 FROM auth."user" u
                 WHERE u.id = f.user_id AND coalesce(u.banned, false)
                   AND (u.ban_expires IS NULL OR u.ban_expires > now()))
     OR EXISTS (SELECT 1 FROM auth.user_deletion d WHERE d.user_id = f.user_id) THEN
    RETURN NULL;
  END IF;
  UPDATE public.calendar_feeds x SET fetches = x.fetches + 1, last_fetched_at = now()
   WHERE x.id = f.id
     AND (x.last_fetched_at IS NULL OR x.last_fetched_at < now() - interval '1 minute');
  RETURN f.user_id;
END $$;
