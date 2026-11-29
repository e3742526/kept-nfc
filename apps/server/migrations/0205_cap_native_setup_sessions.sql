-- Bring setup sessions already extended by sliding renewal back to their original deadline.
UPDATE auth.session
   SET expires_at = created_at + interval '10 minutes'
 WHERE user_agent = 'SheepKeep for iPhone setup'
   AND ip_address IS NULL
   AND expires_at > created_at + interval '10 minutes';
--> statement-breakpoint
-- The database is authoritative for auth mounts, internal calls and older web replicas.
-- Native setup inserts omit the IP address; Better Auth sets one even if the header is empty.
CREATE FUNCTION auth.cap_native_setup_session() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  NEW.expires_at := least(NEW.expires_at, NEW.created_at + interval '10 minutes');
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER cap_native_setup_session
BEFORE INSERT OR UPDATE OF expires_at, created_at, user_agent, ip_address ON auth.session
FOR EACH ROW WHEN (NEW.user_agent = 'SheepKeep for iPhone setup' AND NEW.ip_address IS NULL)
EXECUTE FUNCTION auth.cap_native_setup_session();
