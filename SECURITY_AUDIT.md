# Security audit: Supabase database exposure

Date: 15 Dec 2026. Trigger: Supabase's security email of 12 Dec 2026,
"Table publicly accessible" (`rls_disabled_in_public`) on project FarmBridge
(`wuknigeyufvojsqtntxu`).

## 1. Executive summary

Every table in the database's `public` schema (28 Prisma models plus
`_prisma_migrations`) had Row-Level Security off. Supabase serves that schema
through its REST and GraphQL APIs to the `anon` and `authenticated` roles, so
anyone holding the project's anon key could read, change and delete every row.
That includes `User`: password hashes, password-reset tokens (enough to take
over an account), phone numbers and national ID image links. Reproduced
locally: as `anon`, a user could be read and promoted to `ADMIN`.

FarmBridge doesn't use those APIs. The frontend calls only this Express
backend, and the backend reaches the database only through Prisma and `pg`
with `DATABASE_URL`. So the fix shuts them out entirely: RLS on with no
policies, and no privileges for `anon` or `authenticated`. The backend
connects as the tables' owner, which RLS doesn't apply to, so it is
unaffected. All 122 backend tests pass with the fix, against a database set
up the way Supabase does it (non-superuser owner, Supabase's API roles and
default grants).

How likely it was used: lower than the email suggests. Neither repository
contains, or has ever contained in its git history, a Supabase anon key,
service key or database password, so the key wasn't published by this app.
It is still a critical hole.

## 2. Scope

| Audited | Not audited |
|---|---|
| Which roles and APIs can reach the `public` schema; RLS and grants on every table | The HTTP endpoints, auth flows, input validation and uploads of this backend (Phase 2 of a full audit) |
| How the backend and frontend connect to the database | Supabase Auth, Storage and other schemas (FarmBridge doesn't use them) |
| Git history of both repositories for Supabase keys and database URLs | `npm audit` of dependencies |

This is not a full security audit. The application-level security issues
found earlier while refactoring the frontend are listed, with code
references, under "Security and privacy" in the frontend repository's
`BACKEND_CHANGES.md`.

## 3. Findings

| Severity | Where | Issue | Status |
|---|---|---|---|
| Critical | Every table in `public` | Row-Level Security off; `anon` and `authenticated` hold all privileges (Supabase's defaults), so the REST/GraphQL APIs allow full read, write and delete with the anon key | Fixed: migration `20261215090000_enable_rls_on_public_tables`; also runnable at once as `RLS_POLICIES.sql` |
| Medium | Future migrations | A table added later would again be granted to the API roles and lack RLS | Fixed: the migration revokes the default grants for objects created later; `tests/security/rls.test.js` fails if any table lacks RLS or is granted to those roles |
| Info | Both repositories | Searched the full git history for Supabase project URLs, anon/service keys and `postgres://` URLs with passwords | None found |

## 4. Changes made

- `prisma/migrations/20261215090000_enable_rls_on_public_tables/migration.sql`:
  turns RLS on for every table in `public` (a loop, so it covers all tables
  present when it runs), revokes all table, sequence and function privileges
  from `anon` and `authenticated`, and revokes the default privileges that
  would grant them future objects. Idempotent; skips the role steps on plain
  PostgreSQL where those roles don't exist. No policies are added, so the
  API roles get nothing.
- `tests/security/rls.test.js`: every public table has RLS on, there are no
  policies, the API roles hold no grants, and the backend's role still owns
  and can read the tables. Failed before the migration, passes after.
- `RLS_POLICIES.sql`: the same change for the Supabase SQL Editor, with
  pre-checks, verification queries and a rollback.

Nothing changes for the app: no route, response or query changed.

## 5. Follow-up

1. **Today:** run `RLS_POLICIES.sql` in the Supabase SQL Editor (step 0
   first), or merge this branch and deploy. Then run its VERIFY queries and
   check Advisors → Security.
2. **Check whether the hole was used:** Supabase → Logs → API, filtered to
   `/rest/v1/` and `/graphql/v1/`. FarmBridge never calls these, so any
   request there came from someone else. If there are any, rotate the
   JWT secret (which reissues the anon and service keys), and have users
   reset their passwords.
3. **Optional, stronger:** Project Settings → Data API → turn off the Data
   API (or remove `public` from the exposed schemas). FarmBridge doesn't need
   it, and then even a missing RLS flag exposes nothing.
4. **For every new migration** that creates a table, add
   `ALTER TABLE "X" ENABLE ROW LEVEL SECURITY;`. The default-privilege
   revoke already keeps new tables away from the API roles; the test catches
   the missing flag that the Supabase advisor would report.
5. A full application audit of this backend (endpoints, auth, validation,
   uploads, dependencies) is still to do.
