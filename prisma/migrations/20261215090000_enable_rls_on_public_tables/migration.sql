-- Close Supabase's "rls_disabled_in_public" finding.
--
-- Supabase serves every table in `public` through its REST and GraphQL APIs
-- to the `anon` and `authenticated` roles. With Row-Level Security off,
-- anyone holding the project's anon key could read, change and delete every
-- row, e.g. read password hashes and reset tokens or make themselves ADMIN.
--
-- FarmBridge doesn't use those APIs: the backend reaches the database only
-- through Prisma/pg as the tables' owner, and authorises requests in Express.
-- So the APIs are shut out entirely: RLS on with NO policies (deny all), and
-- no privileges for `anon` or `authenticated`. The owner is not subject to
-- RLS (no FORCE), so the backend is unaffected. `service_role` keeps
-- BYPASSRLS; its key must stay server-side.
--
-- Idempotent, and safe on plain PostgreSQL (local and test databases), where
-- the Supabase roles may not exist.

-- 1. RLS on for every table in `public`, with no policies. A loop rather than
--    a list, so it covers every table that exists when this runs.
DO $$
DECLARE
  t record;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.tablename);
  END LOOP;
END
$$;

-- 2. Take away what Supabase grants the API roles, now and for objects that
--    later migrations create (they run as this same owner role).
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM %I', r);
    END IF;
  END LOOP;
END
$$;
