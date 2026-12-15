-- =============================================================================
-- FarmBridge: close Supabase's "rls_disabled_in_public" finding
-- =============================================================================
--
-- WHY
--   Supabase publishes every table in the `public` schema through its REST
--   (PostgREST) and GraphQL APIs, to the `anon` and `authenticated` roles.
--   With Row-Level Security off, anyone holding the project's anon key can
--   read, change and delete every row: including "User" (password hashes,
--   password-reset tokens, phone numbers, national ID image links).
--
--   FarmBridge doesn't use those APIs. The frontend talks only to the Express
--   backend, and the backend reaches the database only through Prisma and
--   `pg` with DATABASE_URL. So the fix is to shut those APIs out entirely:
--   RLS on with NO policies (default deny), and no privileges for `anon` or
--   `authenticated`. The backend keeps working because it connects as the
--   tables' owner, which RLS doesn't apply to (we do NOT use FORCE).
--
-- The same change ships as the Prisma migration
--   prisma/migrations/20261215090000_enable_rls_on_public_tables, applied by
--   `prisma migrate deploy` on the next deploy. Running this file first is
--   safe: both are idempotent.
--
-- HOW TO RUN
--   Supabase dashboard → SQL Editor → run STEP 0 first and check its results,
--   then run STEPS 1–3 together. Everything here is idempotent: safe to re-run.
-- =============================================================================


-- -----------------------------------------------------------------------------
-- STEP 0 — Checks before changing anything (read-only)
-- -----------------------------------------------------------------------------

-- 0a. Who owns the tables? Expect `postgres` for every row.
--     The user in DATABASE_URL must be this owner (on Supabase's pooler the
--     user looks like `postgres.wuknigeyufvojsqtntxu`, which is the `postgres`
--     role). If any table has another owner, or the backend connects as a
--     different user, STOP: RLS would block the backend for those tables.
select tablename, tableowner, rowsecurity
from pg_tables
where schemaname = 'public'
order by tablename;

-- 0b. Existing policies. Expect no rows. If there are some, STOP and review
--     them: this script adds none and removes none, but they'd start applying.
select schemaname, tablename, policyname, roles, cmd
from pg_policies
where schemaname = 'public';


-- -----------------------------------------------------------------------------
-- STEP 1 — Turn on RLS for every table in `public`, with no policies
-- -----------------------------------------------------------------------------
-- RLS with no policies denies every row to every role it applies to (anon,
-- authenticated). The table owner (`postgres`, used by Prisma) is exempt,
-- and so is `service_role` (it has BYPASSRLS).
-- A loop rather than a fixed list, so tables made by hand or by later
-- migrations are covered too. Today that is the 28 Prisma models plus
-- `_prisma_migrations`.
do $$
declare
  t record;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', t.tablename);
  end loop;
end
$$;


-- -----------------------------------------------------------------------------
-- STEP 2 — Roles: take away what `anon` and `authenticated` were given
-- -----------------------------------------------------------------------------
-- Defence in depth: even if a table someday has RLS off, these roles can't
-- touch it. Neither role is used by FarmBridge.
revoke all on all tables    in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke all on all functions in schema public from anon, authenticated;

-- Tables, sequences and functions that Prisma creates later (as `postgres`)
-- won't be granted to them either. Supabase grants them by default.
alter default privileges for role postgres in schema public
  revoke all on tables    from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on functions from anon, authenticated;


-- -----------------------------------------------------------------------------
-- STEP 3 — Bypass justifications (no SQL)
-- -----------------------------------------------------------------------------
-- `postgres` (table owner; the DATABASE_URL user): bypasses RLS as owner.
--     Justified: it is the backend's own connection. Authorisation is done
--     in the Express routes (JWT + role checks), not by the database.
-- `service_role`: has BYPASSRLS and keeps its grants. Justified only while
--     its key stays server-side; FarmBridge doesn't use it. If it is ever
--     exposed, rotate it in Project Settings → API.
-- No policies are added for `anon` or `authenticated`: nothing in FarmBridge
--     should be reachable through Supabase's REST or GraphQL APIs.


-- -----------------------------------------------------------------------------
-- VERIFY — run after STEPS 1–2
-- -----------------------------------------------------------------------------

-- V1. Every public table has RLS on. Expect NO rows.
select tablename
from pg_tables
where schemaname = 'public' and not rowsecurity;

-- V2. anon and authenticated hold no table privileges. Expect NO rows.
select grantee, table_name, privilege_type
from information_schema.role_table_grants
where table_schema = 'public' and grantee in ('anon', 'authenticated');

-- V3. As anon, reading users fails. Expect: ERROR permission denied for table User.
--     (Run on its own; `reset role` puts you back.)
-- set role anon;
-- select id from public."User" limit 1;
-- reset role;

-- V4. From outside, the REST API returns no data. Replace <ANON_KEY> with the
--     key under Project Settings → API. Expect HTTP 401 or 403 and an error
--     body, never a list of users:
--   curl -s -i "https://wuknigeyufvojsqtntxu.supabase.co/rest/v1/User?select=id&limit=1" \
--     -H "apikey: <ANON_KEY>" -H "Authorization: Bearer <ANON_KEY>"

-- V5. The app still works: sign in on FarmBridge, open the marketplace and an
--     order. Then Supabase → Advisors → Security: the finding should be gone.


-- -----------------------------------------------------------------------------
-- ROLLBACK — only if the backend can't reach its tables after STEP 1
-- -----------------------------------------------------------------------------
-- That would mean it doesn't connect as the owner (see 0a). Turn RLS back off
-- for the moment, then fix the connection user rather than leaving this open:
-- do $$
-- declare t record;
-- begin
--   for t in select tablename from pg_tables where schemaname = 'public' loop
--     execute format('alter table public.%I disable row level security', t.tablename);
--   end loop;
-- end
-- $$;
