-- Discover abandoned claims without exposing extraction contents to the system worker.
-- The retry and the status transition still run in the original requester's app scope.
CREATE FUNCTION kept.stale_extraction_claims(stale_seconds integer)
RETURNS TABLE (id uuid, requested_by uuid, row_version integer, require_2fa boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT e.id, e.requested_by, e.row_version, l.require_2fa
    FROM public.extractions e
    JOIN public.locations l ON l.id = e.location_id AND l.deleted_at IS NULL
    JOIN public.memberships m
      ON m.location_id = e.location_id AND m.user_id = e.requested_by
   WHERE e.status = 'running'
     AND e.updated_at < now() - make_interval(secs => stale_seconds)
     AND m.role <> 'viewer' AND (m.expires_at IS NULL OR m.expires_at > now())
   ORDER BY l.require_2fa, e.updated_at, e.id
   LIMIT 100
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION kept.stale_extraction_claims(integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION kept.stale_extraction_claims(integer) TO kept_system;
