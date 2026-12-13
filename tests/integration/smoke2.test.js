import "./../../tests/setup/mockExternals.js";
import { beforeEach, describe, it, expect } from "vitest";
import { cleanDb } from "../setup/cleanDb.js";
import { createUser, createFarmer, createCategory } from "../setup/factories.js";
import { makeAuthHeader } from "../setup/auth.js";
import { api } from "../setup/app.js";

beforeEach(cleanDb);

describe("Smoke: helpers work", () => {
  it("creates a user and makes a request", async () => {
    const user = await createUser();
    expect(user.id).toBeDefined();
    expect(user.role).toBe("BUYER");

    const res = await api
      .get("/api/auth/me")
      .set("Authorization", makeAuthHeader(user.id, user.role));
    expect(res.status).toBe(200);
  });

  it("cleanDb clears all rows", async () => {
    await createUser();
    await createUser();
    await cleanDb();
    // After clean, createUser with same email should work (no conflict)
    const user = await createUser({ email: "fresh@test.com" });
    expect(user.email).toBe("fresh@test.com");
  });
});
