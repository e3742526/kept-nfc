CREATE TABLE "pending_blob_deletes" (
	"storage_key" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	CONSTRAINT "pending_blob_deletes_kind_chk" CHECK ("kind" IN ('purge', 'import'))
);
--> statement-breakpoint
ALTER TABLE public.pending_blob_deletes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pending_blob_deletes FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_all ON public.pending_blob_deletes FOR ALL TO kept_owner
  USING (true) WITH CHECK (true);
REVOKE ALL ON public.pending_blob_deletes FROM PUBLIC, kept_app, kept_auth, kept_system;
--> statement-breakpoint
CREATE FUNCTION kept.enqueue_blob_deletes(p_kind text, p_keys text[]) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  INSERT INTO public.pending_blob_deletes (kind, storage_key)
  SELECT p_kind, key FROM unnest(p_keys) AS k(key)
  ON CONFLICT (storage_key) DO NOTHING
$$;
--> statement-breakpoint
CREATE FUNCTION kept.list_blob_deletes(p_kind text, p_after text, p_limit integer)
RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT storage_key FROM public.pending_blob_deletes
   WHERE kind = p_kind AND storage_key > p_after
   ORDER BY storage_key LIMIT least(greatest(p_limit, 0), 500)
$$;
--> statement-breakpoint
CREATE FUNCTION kept.take_blob_delete(p_kind text, p_key text) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  WITH taken AS (
    DELETE FROM public.pending_blob_deletes WHERE kind = p_kind AND storage_key = p_key RETURNING 1
  )
  SELECT EXISTS (SELECT FROM taken)
$$;
--> statement-breakpoint
CREATE FUNCTION kept.claim_stale_import(p_id uuid, p_before timestamptz, p_can_delete boolean)
RETURNS TABLE (has_archive boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE need_delete boolean;
BEGIN
  SELECT x.archive_bytes IS NOT NULL OR x.archive_sha256 IS NOT NULL INTO need_delete
    FROM public.import_runs x
   WHERE x.id = p_id AND x.updated_at < p_before AND x.status <> 'running'
     AND (x.status IN ('draft', 'checked') OR x.rows IS NOT NULL OR x.archive_bytes IS NOT NULL
          OR x.archive_sha256 IS NOT NULL OR x.inspect IS NOT NULL OR x.secrets_key_ciphertext IS NOT NULL)
   FOR UPDATE SKIP LOCKED;
  IF NOT FOUND OR (need_delete AND NOT p_can_delete) THEN RETURN; END IF;
  PERFORM kept.clear_import_run(p_id);
  RETURN QUERY SELECT need_delete;
END
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION kept.enqueue_blob_deletes(text,text[]),
  kept.list_blob_deletes(text,text,integer), kept.take_blob_delete(text,text),
  kept.claim_stale_import(uuid,timestamptz,boolean) FROM PUBLIC, kept_app, kept_auth;
GRANT EXECUTE ON FUNCTION kept.enqueue_blob_deletes(text,text[]),
  kept.list_blob_deletes(text,text,integer), kept.take_blob_delete(text,text),
  kept.claim_stale_import(uuid,timestamptz,boolean) TO kept_system;
