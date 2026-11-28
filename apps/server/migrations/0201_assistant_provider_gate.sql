-- Whether a provider resolves in a location for the caller for one task (ProviderResolver,
-- http/modules.ts). The one-argument kept.ai_provider_resolved() asks for extraction only (a photo
-- model), so a provider with a chat model and no photo model turned the AI assistant off as a
-- module while the assistant itself still resolved it: every turn ran with no tools and answered
-- that it couldn't see the inventory. AI capture follows extraction and the assistant follows
-- assistant. Additive: the one-argument function stays for the previous release.
CREATE FUNCTION kept.ai_provider_resolved(p_location uuid, p_task text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT kept.current_user_id() IS NOT NULL
     AND p_task IN ('extraction', 'assistant')
     AND coalesce(p_location IN (SELECT kept.visible_location_ids()), false)
     AND EXISTS (SELECT 1 FROM kept.ai_cascade(p_location, kept.current_user_id(), p_task))
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION kept.ai_provider_resolved(uuid, text) FROM PUBLIC, kept_system;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION kept.ai_provider_resolved(uuid, text) TO kept_app;
