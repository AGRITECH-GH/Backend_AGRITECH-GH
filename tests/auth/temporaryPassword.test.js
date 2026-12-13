import "../setup/mockExternals.js";
import jwt from "jsonwebtoken";
import { beforeEach, describe, it, expect } from "vitest";
import { cleanDb } from "../setup/cleanDb.js";
import { prisma } from "../setup/testSetup.js";
import { createUser, DEFAULT_PASSWORD_PLAIN } from "../setup/factories.js";
import { makeAuthHeader } from "../setup/auth.js";
import { api } from "../setup/app.js";

const TEMPORARY = "Temporary1";
const OWN = "Harvest2026";
const EMAIL = "ama@test.com";

beforeEach(cleanDb);

const logIn = (password, email = EMAIL) => api.post("/api/auth/login").send({ email, password });
const withToken = (request, token) => request.set("Authorization", `Bearer ${token}`);
const changePassword = (token, currentPassword, newPassword) =>
  withToken(api.put("/api/auth/change-password"), token).send({ currentPassword, newPassword });

const registerFarmer = async () => {
  const agentUser = await createUser({ role: "AGENT" });
  await prisma.fieldAgent.create({ data: { userId: agentUser.id, assignedRegion: "Volta", commissionRate: 5 } });
  const request = api
    .post("/api/agents/register-farmer")
    .set("Authorization", makeAuthHeader(agentUser.id, "AGENT"))
    .field({ fullName: "Ama Farmer", email: EMAIL, password: TEMPORARY });
  for (const document of ["nationalId", "farmRegistration", "businessCertificate"]) {
    request.attach(document, Buffer.from("x"), { filename: `${document}.png`, contentType: "image/png" });
  }
  expect((await request).status).toBe(201);
};

describe("A farmer registered by an agent", () => {
  it("can do nothing but replace the temporary password", async () => {
    await registerFarmer();
    const { accessToken, user } = (await logIn(TEMPORARY)).body;
    expect(user.mustChangePassword).toBe(true);

    for (const path of ["/api/orders", "/api/auth/role-setup-status", "/api/listings/inventory-value"]) {
      const res = await withToken(api.get(path), accessToken);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe("PASSWORD_CHANGE_REQUIRED");
    }
    expect((await withToken(api.get("/api/auth/me"), accessToken)).body.user.mustChangePassword).toBe(true);
    expect((await changePassword(accessToken, TEMPORARY, TEMPORARY)).status).toBe(400);

    const changed = await changePassword(accessToken, TEMPORARY, OWN);
    expect(changed.status).toBe(200);
    expect((await withToken(api.get("/api/orders"), changed.body.accessToken)).status).toBe(200);

    expect((await logIn(TEMPORARY)).status).toBe(401);
    expect((await logIn(OWN)).body.user.mustChangePassword).toBe(false);
  });

  it("stays limited after a refresh, until the password is changed", async () => {
    await registerFarmer();
    const login = await logIn(TEMPORARY);
    const { body } = await api.post("/api/auth/refresh").set("Cookie", login.headers["set-cookie"]);
    expect((await withToken(api.get("/api/orders"), body.accessToken)).status).toBe(403);
  });

  it("can replace it with the emailed reset link too", async () => {
    await registerFarmer();
    await prisma.user.update({
      where: { email: EMAIL },
      data: { passwordResetToken: "reset-token", passwordResetTokenExpiry: new Date(Date.now() + 60_000) },
    });
    await api.post("/api/auth/reset-password").send({ token: "reset-token", password: OWN });
    expect((await logIn(OWN)).body.user.mustChangePassword).toBe(false);
  });
});

describe("Everyone else", () => {
  it("isn't asked to, and stays signed in here after changing their password", async () => {
    const { email } = await createUser();
    const first = await logIn(DEFAULT_PASSWORD_PLAIN, email);
    expect(first.body.user.mustChangePassword).toBe(false);
    expect(jwt.decode(first.body.accessToken)).not.toHaveProperty("mustChangePassword");

    const changed = await changePassword(first.body.accessToken, DEFAULT_PASSWORD_PLAIN, OWN);
    const refreshed = (cookie) => api.post("/api/auth/refresh").set("Cookie", cookie);
    expect((await refreshed(changed.headers["set-cookie"])).status).toBe(200);
    expect((await refreshed(first.headers["set-cookie"])).status).toBe(403);
  });
});
