/**
 * Supabase serves every table in `public` through its REST and GraphQL APIs
 * to the `anon` and `authenticated` roles. FarmBridge doesn't use those APIs,
 * so every table must have Row-Level Security on and grant those roles
 * nothing (migration 20261215090000_enable_rls_on_public_tables). A new
 * migration that adds a table must enable RLS on it too, or this fails.
 */
import { describe, it, expect } from "vitest";
import { prisma } from "../setup/testSetup.js";

const API_ROLES = ["anon", "authenticated"];

describe("Supabase API exposure", () => {
  it("has Row-Level Security on for every table in public", async () => {
    const open = await prisma.$queryRaw`
      SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND NOT rowsecurity ORDER BY tablename`;
    expect(open.map((row) => row.tablename)).toEqual([]);
  });

  it("adds no policies, so nothing is let through to the API roles", async () => {
    const policies = await prisma.$queryRaw`
      SELECT tablename, policyname FROM pg_policies WHERE schemaname = 'public'`;
    expect(policies).toEqual([]);
  });

  it("grants the API roles nothing on public tables, where those roles exist", async () => {
    // On plain PostgreSQL the roles may not exist; then there is nothing to grant.
    const grants = await prisma.$queryRaw`
      SELECT grantee, table_name, privilege_type FROM information_schema.role_table_grants
      WHERE table_schema = 'public' AND grantee = ANY(${API_ROLES})`;
    expect(grants).toEqual([]);
  });

  it("keeps the backend's own role able to read and write (it owns the tables)", async () => {
    const [owner] = await prisma.$queryRaw`
      SELECT bool_and(tableowner = current_user) AS owns_all FROM pg_tables WHERE schemaname = 'public'`;
    expect(owner.owns_all).toBe(true);
    await expect(prisma.user.count()).resolves.toBeGreaterThanOrEqual(0);
  });
});
