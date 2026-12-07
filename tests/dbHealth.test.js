// Database health tests (Stage 6): index definitions, the dashboard
// status endpoint, and the -dbcheck owner command.
//
// Safety rules for this file:
// - db/client.js is mocked at the module level (the module the db helpers
//   actually read from) with an in-memory fake: collections are plain
//   Maps, countDocuments supports shallow equality filters, and aggregate
//   implements the $project/$group pipeline getAuthStateStats uses. The
//   guard test below proves the mock is active: if the real module were
//   loaded instead, the guard would see a real MongoClient, not the mock
//   sentinel. Never mock the "mongodb" package here — that does not
//   intercept the bare specifier and caused a live-session wipe in
//   Stage 3. Follow the exact pattern in tests/i18n.test.js.
// - NOTHING in this file may statically import a module that statically
//   imports db/client.js. In this Bun version mock.module does NOT
//   intercept static imports evaluated at test-file load time: a static
//   `import adminRouter from "../routes/admin.js"` evaluates the REAL
//   db/client.js (verified 2026-12-07: it connected to the live MongoDB
//   and ran the startup index creation against it). Dynamic import()
//   inside a test DOES go through the mock, so routes/admin.js and
//   commands/owner/dbcheck.js are loaded with await import() below, never
//   with a static import. db/indexes.js is safe to import statically: it
//   imports nothing.
// - Nothing here touches the live MongoDB, the live bot, or the network:
//   the status endpoint is exercised over localhost HTTP against an
//   Express app built from the real router, with a fake socket.
import { describe, test, expect, mock, beforeEach } from "bun:test";

mock.module("../db/client.js", () => {
  const indexCalls = [];
  const writeCalls = [];
  const failCounts = new Set();
  const failIndexes = new Set();
  let pingFails = false;

  const makeCollection = (name) => {
    const docs = new Map();
    return {
      __name: name,
      __docs: docs,
      createIndex: async (spec, options) => {
        if (failIndexes.has(name)) throw new Error(`index build failed on ${name}`);
        indexCalls.push({ collection: name, spec, options });
        return `${Object.keys(spec).join("_")}_1`;
      },
      countDocuments: async (filter = {}) => {
        if (failCounts.has(name)) throw new Error(`count failed on ${name}`);
        let rows = [...docs.values()];
        for (const [k, v] of Object.entries(filter)) {
          rows = rows.filter((d) => d[k] === v);
        }
        return rows.length;
      },
      // Implements the getAuthStateStats pipeline only: $project a type
      // from the first dash-separated part of $_id, then $group by type.
      aggregate: () => ({
        toArray: async () => {
          const groups = new Map();
          for (const d of docs.values()) {
            const type = String(d._id).split("-")[0];
            groups.set(type, (groups.get(type) || 0) + 1);
          }
          return [...groups.entries()].map(([_id, count]) => ({ _id, count }));
        },
      }),
      findOne: async (query) => {
        const doc = docs.get(query?._id);
        return doc ? { ...doc } : null;
      },
      find: () => ({
        sort: () => ({ toArray: async () => [...docs.values()] }),
        toArray: async () => [...docs.values()],
      }),
      insertOne: async (doc) => {
        writeCalls.push({ collection: name, op: "insertOne" });
        docs.set(doc._id, { ...doc });
        return { insertedId: doc._id };
      },
      updateOne: async (filter, update, options = {}) => {
        writeCalls.push({ collection: name, op: "updateOne" });
        // Real write semantics (same shape as the fakes in
        // tests/sessionRestore.test.js): $set/$inc/$addToSet/$pullAll, and
        // upsert creates the document. Other test files import the admin
        // router, whose collection handles stay bound to the fake that was
        // active when the router was first imported; a no-op updateOne
        // here would make their PATCH/update tests unable to observe a
        // write. Call recording is kept: tests that count writes still
        // see every call.
        let doc = docs.get(filter?._id);
        if (!doc) {
          if (!options?.upsert) return { matchedCount: 0, modifiedCount: 0 };
          doc = { _id: filter._id };
          docs.set(filter._id, doc);
        }
        if (update?.$set) Object.assign(doc, update.$set);
        if (update?.$inc) {
          for (const [k, v] of Object.entries(update.$inc)) {
            doc[k] = (typeof doc[k] === "number" ? doc[k] : 0) + v;
          }
        }
        if (update?.$addToSet) {
          for (const [k, v] of Object.entries(update.$addToSet)) {
            if (!Array.isArray(doc[k])) doc[k] = [];
            const values = v && typeof v === "object" && Array.isArray(v.$each) ? v.$each : [v];
            for (const item of values) if (!doc[k].includes(item)) doc[k].push(item);
          }
        }
        if (update?.$pullAll) {
          for (const [k, values] of Object.entries(update.$pullAll)) {
            if (Array.isArray(doc[k])) doc[k] = doc[k].filter((x) => !values.includes(x));
          }
        }
        return { matchedCount: 1, modifiedCount: 1 };
      },
      deleteOne: async (filter) => {
        writeCalls.push({ collection: name, op: "deleteOne" });
        return { deletedCount: docs.delete(filter?._id) ? 1 : 0 };
      },
      deleteMany: async () => {
        writeCalls.push({ collection: name, op: "deleteMany" });
        return { deletedCount: 0 };
      },
    };
  };

  const collections = {};
  const fakeClient = {
    __mockDbClient: true,
    __collections: collections,
    __indexCalls: indexCalls,
    __writeCalls: writeCalls,
    __failCounts: failCounts,
    __failIndexes: failIndexes,
    __setPingFails: (v) => {
      pingFails = v;
    },
    __reset: () => {
      for (const c of Object.values(collections)) c.__docs.clear();
      indexCalls.length = 0;
      writeCalls.length = 0;
      failCounts.clear();
      failIndexes.clear();
      pingFails = false;
    },
    db: () => ({
      command: async (cmd) => {
        if (cmd?.ping === 1) {
          if (pingFails) throw new Error("ping failed: connection refused");
          return { ok: 1 };
        }
        return { ok: 1 };
      },
      listCollections: () => ({ toArray: async () => [{ name: "AuthTable" }] }),
      createCollection: async () => ({}),
      collection: (name) => (collections[name] ||= makeCollection(name)),
    }),
  };
  return { default: fakeClient };
});

import express from "express";
import { ensureIndexes } from "../db/indexes.js";

// Dynamic imports only (see the safety rules above): importing these
// statically would evaluate the real db/client.js at load time.
const getAdminRouter = async () => (await import("../routes/admin.js")).default;
const getDbcheckCmd = async () => (await import("../commands/owner/dbcheck.js")).default;

const getFakeDb = async () => (await import("../db/client.js")).default;

const seed = async (collection, id, doc = {}) => {
  const fake = await getFakeDb();
  fake.db("MyBotDataDB").collection(collection).__docs.set(id, { _id: id, ...doc });
};

// Distinct counts per collection so a wrong count is easy to spot.
const SEED_COUNTS = {
  AuthTable: 1,
  BotSettings: 1,
  Settings: 2,
  Groups: 3,
  Members: 7,
  ChatLogs: 11,
  CmdStats: 4,
  QuizScores: 6,
  QuizUsedQuestions: 2,
  NigeriaQuizScores: 5,
  NigeriaQuizUsedQuestions: 1,
  WhoAmIScores: 3,
  WordGameScores: 8,
  FootballNewsItems: 9,
  FootballNewsSources: 2,
  SavedContacts: 12,
  Reminders: 2,
  Referrals: 1,
  Plugins: 3,
  PluginSources: 2,
  PluginConfig: 4,
  TelegramGoalPosts: 6,
};

const seedAll = async () => {
  // AuthState: 5 docs across 4 key types (creds, app-state-sync-key,
  // sender-key, session) for the byType breakdown.
  await seed("AuthState", "creds", { value: {} });
  await seed("AuthState", "app-state-sync-key-0001", { value: {} });
  await seed("AuthState", "app-state-sync-key-0002", { value: {} });
  await seed("AuthState", "sender-key-aaa", { value: {} });
  await seed("AuthState", "session-xyz", { value: {} });
  for (const [collection, count] of Object.entries(SEED_COUNTS)) {
    for (let i = 0; i < count; i++) {
      await seed(collection, `${collection.toLowerCase()}-${i}`);
    }
  }
};

beforeEach(async () => {
  const fake = await getFakeDb();
  fake.__reset();
  await seedAll();
});

describe("dbHealth (Stage 6)", () => {
  test("guard: the fake db/client.js is active, not the real MongoClient", async () => {
    const fake = await getFakeDb();
    expect(fake.__mockDbClient).toBe(true);
    expect(typeof fake.db).toBe("function");
  });

  test("ensureIndexes covers the hot collections, all background, no AuthState", async () => {
    const fake = await getFakeDb();
    const created = await ensureIndexes(fake.db("MyBotDataDB"));

    expect(created.length).toBeGreaterThan(10);
    for (const entry of created) {
      expect(entry.options.background).toBe(true);
    }

    const has = (collection, spec) =>
      created.some(
        (e) => e.collection === collection && JSON.stringify(e.spec) === JSON.stringify(spec),
      );
    expect(has("Groups", { isBotOn: 1 })).toBe(true);
    expect(has("Groups", { isNewsOn: 1 })).toBe(true);
    expect(has("Members", { totalmsg: -1 })).toBe(true);
    expect(has("ChatLogs", { groupJid: 1, timestamp: 1 })).toBe(true);
    expect(has("ChatLogs", { timestamp: 1 })).toBe(true);
    expect(has("CmdStats", { group: 1, cmd: 1 })).toBe(true);
    expect(has("QuizScores", { groupJid: 1, points: -1, correct: -1 })).toBe(true);
    expect(has("NigeriaQuizScores", { groupJid: 1, points: -1, correct: -1 })).toBe(true);
    expect(has("WhoAmIScores", { groupJid: 1, points: -1, correct: -1 })).toBe(true);
    expect(has("WordGameScores", { groupJid: 1, points: -1, correct: -1 })).toBe(true);
    expect(has("Reminders", { reminded: 1, remindAt: 1 })).toBe(true);
    expect(has("Reminders", { jid: 1, reminded: 1, remindAt: 1 })).toBe(true);
    expect(has("FootballNewsItems", { time: -1 })).toBe(true);
    expect(has("SavedContacts", { status: 1 })).toBe(true);
    expect(has("Referrals", { "users.jid": 1 })).toBe(true);
    expect(has("Plugins", { installedAt: 1 })).toBe(true);

    // AuthState needs nothing beyond its default _id index.
    expect(created.some((e) => e.collection === "AuthState")).toBe(false);

    // The ChatLogs TTL keeps its 7-day expiry.
    const ttl = created.find(
      (e) => e.collection === "ChatLogs" && JSON.stringify(e.spec) === '{"timestamp":1}',
    );
    expect(ttl.options.expireAfterSeconds).toBe(7 * 24 * 60 * 60);
  });

  test("ensureIndexes is idempotent in shape: a second call issues the same calls", async () => {
    const fake = await getFakeDb();
    await ensureIndexes(fake.db("MyBotDataDB"));
    const firstCalls = JSON.parse(JSON.stringify(fake.__indexCalls));
    fake.__indexCalls.length = 0;

    const second = await ensureIndexes(fake.db("MyBotDataDB"));
    expect(second.length).toBe(firstCalls.length);
    expect(fake.__indexCalls).toEqual(firstCalls);
  });

  test("ensureIndexes keeps going when one index fails", async () => {
    const fake = await getFakeDb();
    fake.__failIndexes.add("Referrals");
    const created = await ensureIndexes(fake.db("MyBotDataDB"));
    expect(created.some((e) => e.collection === "Referrals")).toBe(false);
    expect(created.some((e) => e.collection === "Plugins")).toBe(true);
    expect(created.length).toBeGreaterThan(10);
  });

  test("GET /api/status returns the db object, caches stats, survives DB failure", async () => {
    const adminRouter = await getAdminRouter();
    const app = express();
    app.locals.sock = { user: { id: "1:1@test" }, authState: { creds: { registered: true } } };
    app.use(adminRouter);
    const server = app.listen(0);
    const port = server.address().port;
    try {
      const get = async () => {
        const res = await fetch(`http://127.0.0.1:${port}/api/status`);
        expect(res.status).toBe(200);
        return res.json();
      };

      // Healthy: existing fields untouched, db object present.
      const first = await get();
      expect(first.connected).toBe(true);
      expect(first.registered).toBe(true);
      expect(first.db.ok).toBe(true);
      expect(first.db.authState.total).toBe(5);
      expect(first.db.authState.byType).toEqual({ creds: 1, app: 2, sender: 1, session: 1 });

      // Stats are cached: new docs do not change the next poll.
      await seed("AuthState", "app-state-sync-key-0003", { value: {} });
      await seed("AuthState", "session-abc", { value: {} });
      const second = await get();
      expect(second.db.ok).toBe(true);
      expect(second.db.authState.total).toBe(5);

      // Dead database: the endpoint still answers, with ok:false and an
      // error message, and the connection fields intact.
      const fake = await getFakeDb();
      fake.__setPingFails(true);
      const failed = await get();
      expect(failed.connected).toBe(true);
      expect(failed.registered).toBe(true);
      expect(failed.db.ok).toBe(false);
      expect(typeof failed.db.error).toBe("string");
      expect(failed.db.error.length).toBeGreaterThan(0);
      fake.__setPingFails(false);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test("-dbcheck reports counts and the AuthState breakdown and modifies nothing", async () => {
    const fake = await getFakeDb();
    const dbcheckCmd = await getDbcheckCmd();
    const sent = [];
    const sendMessageWTyping = async (to, content) => {
      sent.push(content.text);
    };

    const cmd = dbcheckCmd();
    expect(cmd.cmd).toContain("dbcheck");
    expect(cmd.section).toBe("owner");
    expect(typeof cmd.desc).toBe("string");
    expect(typeof cmd.usage).toBe("string");

    const writesBefore = fake.__writeCalls.length;
    await cmd.handler(null, { key: { id: "fake" } }, "owner@test", [], {
      sendMessageWTyping,
    });

    expect(sent.length).toBe(1);
    const text = sent[0];
    expect(text).toContain("AuthState: 5");
    for (const [collection, count] of Object.entries(SEED_COUNTS)) {
      expect(text).toContain(`${collection}: ${count}`);
    }
    expect(text).toContain("AuthState breakdown (5 total)");
    expect(text).toContain("creds: 1");
    expect(text).toContain("app: 2");
    expect(text).toContain("Read only");
    // Plain English, no em dashes in user-facing copy.
    expect(text).not.toContain("—");
    // Read-only: no insert, update or delete anywhere.
    expect(fake.__writeCalls.length).toBe(writesBefore);
  });

  test("-dbcheck reports a failing collection as unknown instead of crashing", async () => {
    const fake = await getFakeDb();
    fake.__failCounts.add("Referrals");
    const dbcheckCmd = await getDbcheckCmd();
    const sent = [];
    const sendMessageWTyping = async (to, content) => {
      sent.push(content.text);
    };

    const cmd = dbcheckCmd();
    await cmd.handler(null, { key: { id: "fake" } }, "owner@test", [], {
      sendMessageWTyping,
    });

    expect(sent.length).toBe(1);
    expect(sent[0]).toContain("Referrals: unknown");
    expect(sent[0]).toContain("Groups: 3");
    expect(sent[0]).toContain("AuthState breakdown (5 total)");
    expect(fake.__writeCalls.length).toBe(0);
  });
});
