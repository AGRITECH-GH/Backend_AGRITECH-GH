import "../setup/mockExternals.js";
import { beforeEach, describe, it, expect } from "vitest";
import { cleanDb } from "../setup/cleanDb.js";
import { prisma } from "../setup/testSetup.js";
import { createUser } from "../setup/factories.js";
import { makeAuthHeader } from "../setup/auth.js";
import { api } from "../setup/app.js";

let user;

beforeEach(async () => {
  await cleanDb();
  user = await createUser();
});

const asUser = (request) => request.set("Authorization", makeAuthHeader(user.id, user.role));

describe("Reading a conversation", () => {
  it("goes from the newest messages back, each page oldest to newest", async () => {
    const other = await createUser();
    const conversation = await prisma.conversation.create({
      data: { participantAId: user.id, participantBId: other.id },
    });
    await prisma.message.createMany({
      data: [1, 2, 3, 4, 5].map((n) => ({
        content: String(n),
        // 3 and 4 share a time, as messages sent together can
        sentAt: new Date(2026, 0, 1, 0, n === 4 ? 3 : n),
        senderId: user.id,
        receiverId: other.id,
        conversationId: conversation.id,
      })),
    });
    const url = `/api/conversations/${conversation.id}/messages`;
    const read = async (query) => (await asUser(api.get(`${url}?limit=2&${query}`))).body;
    const contents = (page) => page.messages.map((message) => message.content);

    const newest = await read("before=now");
    const middle = await read(`before=${newest.messages[0].id}`);
    const oldest = await read(`before=${middle.messages[0].id}`);

    const all = [oldest, middle, newest].flatMap(contents);
    expect([...all].sort()).toEqual(["1", "2", "3", "4", "5"]);
    expect(contents(newest)[1]).toBe("5");
    expect(contents(oldest)).toEqual(["1"]);
    expect([newest, middle, oldest].map((page) => page.hasEarlier)).toEqual([true, true, false]);

    // Counting pages from the start still works as before
    expect(contents(await read("page=1"))[0]).toBe("1");
    expect((await asUser(api.get(`${url}?before=rubbish`))).status).toBe(400);
  });
});

describe("Realtime channel access", () => {
  const authorize = (body) => asUser(api.post("/api/pusher/auth")).type("form").send(body);

  it("signs the user in to their own channel only", async () => {
    const own = `private-user-${user.id}`;
    const res = await authorize({ socket_id: "123.456", channel_name: own });
    expect(res.status).toBe(200);
    expect(res.body.auth).toContain(own);

    const foreign = { socket_id: "123.456", channel_name: "private-user-someone" };
    expect((await authorize(foreign)).status).toBe(403);
    expect((await authorize({ socket_id: "bad", channel_name: own })).status).toBe(400);
    expect((await api.post("/api/pusher/auth")).status).toBe(401);
  });
});
