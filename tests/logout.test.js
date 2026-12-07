// Logout command tests (Stage 3): confirmation and owner gating.
// The confirmation state machine is tested at unit level with a fake
// socket, so no live WhatsApp connection is needed.
//
// DATABASE SAFETY: the logout path wipes the AuthState collection, so
// these tests must never reach the real MongoDB. Bun 1.4.4 does NOT
// intercept the bare "mongodb" package specifier with mock.module (a
// repro test showed the real MongoClient loading anyway), so the mock
// below replaces ../db/client.js itself, the one module core/auth.js
// reads the client from. The first test asserts the fake is actually
// active (mdClient.__fake), so if mocking ever silently stops working
// the suite fails loudly instead of touching the real database.
import { describe, test, expect, mock, jest } from "bun:test";

const deletedCollections = [];
const fakeCollection = (name) => ({
  deleteMany: async () => {
    deletedCollections.push(name);
    return { deletedCount: 3 };
  },
  findOne: async () => null,
  bulkWrite: async () => ({}),
  countDocuments: async () => 0,
  aggregate: () => ({ toArray: async () => [] }),
  createIndex: async () => ({}),
});

mock.module("../db/client.js", () => ({
  default: {
    __fake: true,
    db: () => ({
      listCollections: () => ({ toArray: async () => [] }),
      createCollection: async () => ({}),
      collection: (name) => fakeCollection(name),
    }),
  },
}));

import mdClient from "../db/client.js";
import logoutModule, { handleLogoutConfirm } from "../commands/owner/logout.js";

const { handler } = logoutModule();
const FROM = "15550001111@s.whatsapp.net";

// Recorder for the dispatcher's sendMessageWTyping.
const makeCtx = ({ isOwner = true, senderJid = "owner@s.whatsapp.net" } = {}) => {
  const sent = [];
  return {
    sent,
    msgInfoObj: {
      isOwner,
      senderJid,
      sendMessageWTyping: async (_to, content) => {
        sent.push(content.text);
        return {};
      },
    },
  };
};

// Fake Baileys socket: only the calls the logout path makes.
const makeSock = ({ registered = true } = {}) => {
  const sent = [];
  const calls = [];
  return {
    sent,
    calls,
    authState: { creds: { registered } },
    user: { id: "15550001111@s.whatsapp.net" },
    sendMessage: async (_jid, content) => {
      sent.push(content.text);
      return {};
    },
    logout: async () => {
      calls.push("logout");
    },
  };
};

const confirmMsg = (text, { fromMe = true, remoteJid = "owner@s.whatsapp.net" } = {}) => ({
  key: { remoteJid, fromMe, id: "msg-1" },
  message: { conversation: text },
});

describe("-logout command", () => {
  test("safety: the database client is the fake, never the real MongoDB", () => {
    expect(mdClient.__fake).toBe(true);
  });

  test("non-owner is refused and nothing is queued", async () => {
    const sock = makeSock();
    const { sent, msgInfoObj } = makeCtx({ isOwner: false });
    await handler(sock, {}, FROM, [], msgInfoObj);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("Only the owner");
    // The refusal queued nothing: the owner can still start a logout.
    const owner = makeCtx({ isOwner: true, senderJid: "owner@s.whatsapp.net" });
    await handler(sock, {}, FROM, [], owner.msgInfoObj);
    expect(owner.sent[0]).toContain("Are you sure");
    await handler(sock, {}, FROM, ["cancel"], owner.msgInfoObj);
    expect(owner.sent[1]).toBe("Logout cancelled.");
  });

  test("asks for confirmation, then confirms and logs out", async () => {
    const sock = makeSock();
    const { sent, msgInfoObj } = makeCtx({ senderJid: "owner-a@s.whatsapp.net" });
    await handler(sock, {}, FROM, [], msgInfoObj);
    expect(sent[0]).toContain("Are you sure");
    expect(sent[0]).toContain("60 seconds");
    expect(sock.calls).toEqual([]);

    await handler(sock, {}, FROM, ["yes"], msgInfoObj);
    expect(sock.calls).toEqual(["logout"]);
    expect(sock.sent[0]).toContain("Logging out of WhatsApp now");
    expect(sock.authState.creds.registered).toBe(false);
    // The wipe ran against the fake client only.
    expect(deletedCollections).toContain("AuthState");
  });

  test("second -logout while one is pending says it is already waiting", async () => {
    const sock = makeSock();
    const { sent, msgInfoObj } = makeCtx({ senderJid: "owner-b@s.whatsapp.net" });
    await handler(sock, {}, FROM, [], msgInfoObj);
    await handler(sock, {}, FROM, [], msgInfoObj);
    expect(sent[1]).toContain("already waiting for confirmation");
    expect(sock.calls).toEqual([]);
    await handler(sock, {}, FROM, ["cancel"], msgInfoObj);
    expect(sent[2]).toBe("Logout cancelled.");
  });

  test("-logout yes with nothing pending says so and does not log out", async () => {
    const sock = makeSock();
    const { sent, msgInfoObj } = makeCtx({ senderJid: "owner-c@s.whatsapp.net" });
    await handler(sock, {}, FROM, ["yes"], msgInfoObj);
    expect(sent[0]).toContain("No logout is waiting for confirmation");
    expect(sock.calls).toEqual([]);
  });

  test("-logout cancel with nothing pending says so", async () => {
    const sock = makeSock();
    const { sent, msgInfoObj } = makeCtx({ senderJid: "owner-d@s.whatsapp.net" });
    await handler(sock, {}, FROM, ["cancel"], msgInfoObj);
    expect(sent[0]).toContain("No logout is waiting for confirmation");
  });

  test("an unknown argument shows usage instead of logging out", async () => {
    const sock = makeSock();
    const { sent, msgInfoObj } = makeCtx({ senderJid: "owner-e@s.whatsapp.net" });
    await handler(sock, {}, FROM, ["bogus"], msgInfoObj);
    expect(sent[0]).toContain("Usage: -logout");
    expect(sock.calls).toEqual([]);
  });

  test("confirming while not logged in reports nothing to log out from", async () => {
    const sock = makeSock({ registered: false });
    const { sent, msgInfoObj } = makeCtx({ senderJid: "owner-f@s.whatsapp.net" });
    await handler(sock, {}, FROM, [], msgInfoObj);
    await handler(sock, {}, FROM, ["yes"], msgInfoObj);
    expect(sock.calls).toEqual([]);
    expect(sock.sent[0]).toContain("not logged in to WhatsApp");
  });

  test("a pending logout expires after 60 seconds", async () => {
    const sock = makeSock();
    const { sent, msgInfoObj } = makeCtx({ senderJid: "owner-g@s.whatsapp.net" });
    await handler(sock, {}, FROM, [], msgInfoObj);
    expect(sent[0]).toContain("Are you sure");
    jest.useFakeTimers();
    try {
      jest.advanceTimersByTime(61_000);
      await handler(sock, {}, FROM, ["yes"], msgInfoObj);
    } finally {
      jest.useRealTimers();
    }
    expect(sent[1]).toContain("No logout is waiting for confirmation");
    expect(sock.calls).toEqual([]);
  });
});

describe("handleLogoutConfirm plain-message confirm", () => {
  test("'yes' with nothing pending passes through untouched", async () => {
    const sock = makeSock();
    const consumed = await handleLogoutConfirm(sock, confirmMsg("yes"));
    expect(consumed).toBe(false);
    expect(sock.calls).toEqual([]);
  });

  test("'yes' from the owner with a pending logout logs out", async () => {
    const sock = makeSock();
    const { msgInfoObj } = makeCtx({ senderJid: "owner-h@s.whatsapp.net" });
    await handler(sock, {}, FROM, [], msgInfoObj);
    const consumed = await handleLogoutConfirm(
      sock,
      confirmMsg("yes", { remoteJid: "owner-h@s.whatsapp.net" }),
    );
    expect(consumed).toBe(true);
    expect(sock.calls).toEqual(["logout"]);
  });

  test("'no' from the owner cancels and does not log out", async () => {
    const sock = makeSock();
    const { msgInfoObj } = makeCtx({ senderJid: "owner-i@s.whatsapp.net" });
    await handler(sock, {}, FROM, [], msgInfoObj);
    const consumed = await handleLogoutConfirm(
      sock,
      confirmMsg("no", { remoteJid: "owner-i@s.whatsapp.net" }),
    );
    expect(consumed).toBe(true);
    expect(sock.calls).toEqual([]);
    expect(sock.sent[0]).toBe("Logout cancelled.");
  });

  test("'yes' from a non-owner is ignored", async () => {
    const sock = makeSock();
    const { msgInfoObj } = makeCtx({ senderJid: "owner-j@s.whatsapp.net" });
    await handler(sock, {}, FROM, [], msgInfoObj);
    const consumed = await handleLogoutConfirm(
      sock,
      confirmMsg("yes", { fromMe: false, remoteJid: "stranger@s.whatsapp.net" }),
    );
    expect(consumed).toBe(false);
    expect(sock.calls).toEqual([]);
    // Clean up the pending logout left behind.
    await handler(sock, {}, FROM, ["cancel"], msgInfoObj);
  });

  test("any other text passes through and leaves the pending logout alone", async () => {
    const sock = makeSock();
    const { sent, msgInfoObj } = makeCtx({ senderJid: "owner-k@s.whatsapp.net" });
    await handler(sock, {}, FROM, [], msgInfoObj);
    const consumed = await handleLogoutConfirm(
      sock,
      confirmMsg("hello", { remoteJid: "owner-k@s.whatsapp.net" }),
    );
    expect(consumed).toBe(false);
    // Still pending: a later "yes" still works.
    await handler(sock, {}, FROM, ["yes"], msgInfoObj);
    expect(sock.calls).toEqual(["logout"]);
    expect(sent).toHaveLength(1);
  });

  test("'yes' inside an ephemeral message still confirms", async () => {
    const sock = makeSock();
    const { msgInfoObj } = makeCtx({ senderJid: "owner-l@s.whatsapp.net" });
    await handler(sock, {}, FROM, [], msgInfoObj);
    const msg = {
      key: { remoteJid: "owner-l@s.whatsapp.net", fromMe: true, id: "msg-2" },
      message: { ephemeralMessage: { message: { conversation: "yes" } } },
    };
    expect(await handleLogoutConfirm(sock, msg)).toBe(true);
    expect(sock.calls).toEqual(["logout"]);
  });
});
