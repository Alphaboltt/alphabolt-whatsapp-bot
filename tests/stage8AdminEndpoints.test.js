// Stage 8 admin-endpoint tests: auth gating, the status db shape, the
// plugin install preview allowlist, and the restore preview identity
// guard, all exercised over localhost HTTP against the real router.
//
// Safety rules for this file:
// - db/client.js is mocked at the module level (the module the code
//   actually reads from) with an in-memory fake that has real write
//   semantics: updateOne honours $set/$inc/$addToSet/$pullAll and upsert,
//   deleteOne/deleteMany remove, bulkWrite applies its ops, and find
//   filters and sorts. The guard tests below prove the mock is active
//   AND that the active fake really persists writes: if another file's
//   stub fake ever leaked in here, the probe test fails loudly instead
//   of letting later tests pass against a fake that drops writes.
//   Never mock the "mongodb" package here, that does not intercept the
//   bare specifier and caused a live-session wipe in Stage 3.
// - NOTHING in this file may statically import a module that statically
//   imports db/client.js. routes/admin.js is loaded with await import()
//   inside beforeAll, never with a static import (same pattern as
//   tests/dbHealth.test.js).
// - Bun shares module registries across test files, so the router keeps
//   the collection handles it was first imported with, bound to
//   whichever fake was active then. Seeding this file's own fake is
//   invisible to the router, so every seed and read below goes through
//   the exact shared objects the route handlers use (the cached module
//   instances: getAuthStateCollection(), the group handle, mongoStores()).
//   A seed through one of those is visible to the endpoint by
//   construction, whatever fake won the binding. The two fixture fixes
//   this relies on are in tests/dbHealth.test.js (updateOne/deleteOne
//   gained real write semantics instead of no-op stubs) and
//   tests/stage5Features.test.js (find gained a sort stub, so the plugin
//   list chain works against that fake too).
// - GET /api/status is the one exception: its AuthState stats are cached
//   for 30 seconds in the router module, so in a full run this test sees
//   another file's cached numbers. It asserts the shape the UI needs
//   (ok, store, authState total and byType, internally consistent) and
//   not the seed values. Exact totals and byType are covered by
//   tests/dbHealth.test.js against its own fake.
// - Nothing here touches the live MongoDB, the live bot, or the network.
//   The one read of a real file on disk is the restore-preview test,
//   which READS the existing device-3 backup file in the repo root
//   (read-only, never written, never deleted) so the real readBackupFile
//   path is exercised against a mismatched live identity. No backup is
//   created, no restore is confirmed, no plugin is installed, removed,
//   reloaded or enabled anywhere in this file.
import { describe, test, expect, mock, beforeEach, beforeAll, afterAll } from "bun:test";

mock.module("../db/client.js", () => {
  const setPath = (doc, dotted, value) => {
    const parts = String(dotted).split(".");
    let at = doc;
    for (let i = 0; i < parts.length - 1; i++) {
      if (typeof at[parts[i]] !== "object" || at[parts[i]] === null) at[parts[i]] = {};
      at = at[parts[i]];
    }
    at[parts[parts.length - 1]] = value;
  };

  const applyUpdate = (doc, update = {}) => {
    if (update.$set) for (const [k, v] of Object.entries(update.$set)) setPath(doc, k, v);
    if (update.$inc) {
      for (const [k, v] of Object.entries(update.$inc)) {
        doc[k] = (typeof doc[k] === "number" ? doc[k] : 0) + v;
      }
    }
    if (update.$addToSet) {
      for (const [k, v] of Object.entries(update.$addToSet)) {
        if (!Array.isArray(doc[k])) doc[k] = [];
        const values = v && typeof v === "object" && Array.isArray(v.$each) ? v.$each : [v];
        for (const item of values) if (!doc[k].includes(item)) doc[k].push(item);
      }
    }
    if (update.$pullAll) {
      for (const [k, values] of Object.entries(update.$pullAll)) {
        if (Array.isArray(doc[k])) doc[k] = doc[k].filter((x) => !values.includes(x));
      }
    }
  };

  const matchesQuery = (doc, query = {}) => {
    for (const [k, v] of Object.entries(query)) {
      if (k === "_id" && v && typeof v === "object" && Array.isArray(v.$in)) {
        if (!v.$in.includes(doc._id)) return false;
      } else if (doc[k] !== v) {
        return false;
      }
    }
    return true;
  };

  const makeCollection = (name) => {
    const docs = new Map();
    return {
      __name: name,
      __docs: docs,
      createIndex: async () => ({}),
      countDocuments: async (filter = {}) =>
        [...docs.values()].filter((d) => matchesQuery(d, filter)).length,
      // Implements the two aggregate shapes the code under test uses:
      // getMongoAuthStateStats groups by the first dash part of $_id,
      // getCommandStats groups by $cmd summing $count.
      aggregate: (pipeline = []) => ({
        toArray: async () => {
          const groupsDocs = Array.isArray(pipeline)
            ? pipeline.some((s) => s?.$group?._id === "$cmd")
            : false;
          const groups = new Map();
          for (const d of docs.values()) {
            if (groupsDocs) {
              const key = d.cmd || "unknown";
              groups.set(key, (groups.get(key) || 0) + (d.count || 0));
            } else {
              const type = String(d._id).split("-")[0];
              groups.set(type, (groups.get(type) || 0) + 1);
            }
          }
          return [...groups.entries()].map(([_id, count]) => ({ _id, count }));
        },
      }),
      findOne: async (query) => {
        const doc = docs.get(query?._id);
        return doc ? { ...doc } : null;
      },
      find: (query = {}, options = {}) => {
        const run = async () => {
          let list = [...docs.values()].filter((d) => matchesQuery(d, query));
          if (options?.projection) {
            list = list.map((d) => {
              const out = { _id: d._id };
              for (const [k, v] of Object.entries(options.projection)) {
                if (v && k !== "_id") out[k] = d[k];
              }
              return out;
            });
          }
          return list.map((d) => ({ ...d }));
        };
        return {
          toArray: run,
          sort: (spec = {}) => ({
            toArray: async () => {
              const list = await run();
              const [[key, dir]] = Object.entries(spec);
              if (key) {
                list.sort((a, b) => {
                  const av = a[key];
                  const bv = b[key];
                  if (av == null && bv == null) return 0;
                  if (av == null) return 1;
                  if (bv == null) return -1;
                  return (av < bv ? -1 : av > bv ? 1 : 0) * (dir === -1 ? -1 : 1);
                });
              }
              return list;
            },
          }),
        };
      },
      insertOne: async (doc) => {
        docs.set(doc._id, { ...doc });
        return { insertedId: doc._id };
      },
      updateOne: async (filter, update, options = {}) => {
        let doc = docs.get(filter?._id);
        if (!doc) {
          if (!options.upsert) return { matchedCount: 0, modifiedCount: 0 };
          doc = { _id: filter._id };
          docs.set(filter._id, doc);
          applyUpdate(doc, update);
          return { matchedCount: 0, modifiedCount: 0, upsertedId: filter._id };
        }
        applyUpdate(doc, update);
        return { matchedCount: 1, modifiedCount: 1 };
      },
      deleteOne: async (filter) => {
        const deleted = docs.delete(filter?._id) ? 1 : 0;
        return { deletedCount: deleted };
      },
      deleteMany: async (filter = {}) => {
        let deleted = 0;
        for (const d of [...docs.values()]) {
          if (matchesQuery(d, filter)) {
            docs.delete(d._id);
            deleted += 1;
          }
        }
        return { deletedCount: deleted };
      },
      bulkWrite: async (ops) => {
        let insertedCount = 0;
        let modifiedCount = 0;
        let deletedCount = 0;
        for (const op of ops || []) {
          if (op.insertOne?.document) {
            docs.set(op.insertOne.document._id, { ...op.insertOne.document });
            insertedCount += 1;
          }
          if (op.updateOne) {
            const id = op.updateOne.filter?._id;
            let existing = docs.get(id);
            if (!existing && op.updateOne.upsert) {
              existing = { _id: id };
              docs.set(id, existing);
            }
            if (existing) {
              applyUpdate(existing, op.updateOne.update);
              modifiedCount += 1;
            }
          }
          if (op.deleteOne) {
            if (docs.delete(op.deleteOne.filter?._id)) deletedCount += 1;
          }
        }
        return { insertedCount, modifiedCount, deletedCount };
      },
    };
  };

  const collections = {};
  const fakeClient = {
    __mockDbClient: true,
    __collections: collections,
    __reset: () => {
      for (const c of Object.values(collections)) c.__docs.clear();
    },
    db: () => ({
      command: async () => ({ ok: 1 }),
      listCollections: () => ({ toArray: async () => [{ name: "AuthTable" }] }),
      createCollection: async () => ({}),
      collection: (name) => (collections[name] ||= makeCollection(name)),
    }),
  };
  return { default: fakeClient };
});

import express from "express";
import session from "express-session";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BufferJSON } from "baileys";

// Test-only admin password, set before the router is imported so the
// dotenv load inside the router cannot replace it with the live one.
const TEST_ADMIN_PASSWORD = "stage8-test-admin-password";
process.env.ADMIN_PASSWORD = TEST_ADMIN_PASSWORD;
process.env.SESSION_STORE = "mongodb";
process.env.GOOGLE_CLIENT_ID = "";
process.env.GOOGLE_CLIENT_SECRET = "";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const IDENTITY_3 = "15519003377:3@s.whatsapp.net";
const IDENTITY_5 = "15519003377:5@s.whatsapp.net";
const DEVICE3_BACKUP = "authstate-backup-device3-1796671057107.json";
const DEFAULT_SOURCE_PREFIX = "https://raw.githubusercontent.com/WealthFinanceT/";

// Dynamic imports only (see the safety rules above).
const getAdminRouter = async () => (await import("../routes/admin.js")).default;
const getFakeDb = async () => (await import("../db/client.js")).default;

// Shared handles (see the safety rules above): the exact objects the
// route handlers read and write. Collection calls used here exist on
// every fake in this repo.
const getSharedAuthState = async () => {
  const { getAuthStateCollection } = await import("../utils/sessionBackup.js");
  return getAuthStateCollection();
};
const getSharedGroup = async () => (await import("../db/groupData.js")).group;
const getSharedPluginStores = async () => {
  const { mongoStores } = await import("../utils/pluginManager.js");
  return mongoStores();
};

const credsValue = (identity) =>
  JSON.stringify({ me: { id: identity }, registered: true }, BufferJSON.replacer);

let server;
let port;
let adminCookie = "";

const base = () => `http://127.0.0.1:${port}`;
const authed = (pathName, opts = {}) =>
  fetch(base() + pathName, {
    ...opts,
    headers: { ...(opts.headers || {}), cookie: adminCookie, "content-type": "application/json" },
  });
const unauthed = (pathName, opts = {}) => fetch(base() + pathName, opts);
const post = (pathName, body, cookie = true) =>
  (cookie ? authed : unauthed)(pathName, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body || {}),
  });

const snapshotAuthState = async () => {
  const auth = await getSharedAuthState();
  const docs = await auth.find({}).toArray();
  docs.sort((a, b) => (a._id < b._id ? -1 : a._id > b._id ? 1 : 0));
  return JSON.stringify(docs);
};

beforeAll(async () => {
  const adminRouter = await getAdminRouter();
  const app = express();
  app.use(express.json());
  app.use(session({ secret: "stage8-test-secret", resave: false, saveUninitialized: false }));
  app.use(adminRouter);
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  port = server.address().port;

  const res = await fetch(`${base()}/api/admin/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password: TEST_ADMIN_PASSWORD }),
  });
  expect(res.status).toBe(200);
  const setCookie =
    typeof res.headers.getSetCookie === "function"
      ? res.headers.getSetCookie()
      : [res.headers.get("set-cookie") || ""];
  adminCookie = setCookie.map((c) => c.split(";")[0]).join("; ");
  expect(adminCookie).toContain("connect.sid");
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(async () => {
  const fake = await getFakeDb();
  if (typeof fake.__reset === "function") fake.__reset();
  else for (const c of Object.values(fake.__collections || {})) c.__docs?.clear();
});

describe("guard: the fake db/client.js is active and really persists writes", () => {
  test("db/client.js resolves to the mock, never the live client", async () => {
    const fake = await getFakeDb();
    expect(fake.__mockDbClient).toBe(true);
    expect(typeof fake.db).toBe("function");
  });

  test("a write through one collection() handle is visible through another", async () => {
    const fake = await getFakeDb();
    const first = fake.db("MyBotDataDB").collection("__stage8probe");
    await first.insertOne({ _id: "probe-1", value: "before" });
    await first.updateOne({ _id: "probe-2" }, { $set: { value: "upserted" } }, { upsert: true });
    // A second handle to the same collection must see both writes. A
    // stub fake that drops writes (or hands out a fresh map per call)
    // fails here, which is the point: later tests must not silently
    // pass against a fake that forgets.
    const second = fake.db("MyBotDataDB").collection("__stage8probe");
    expect((await second.findOne({ _id: "probe-1" }))?.value).toBe("before");
    expect((await second.findOne({ _id: "probe-2" }))?.value).toBe("upserted");
    expect(await second.countDocuments()).toBe(2);
  });
});

describe("admin login", () => {
  test("a wrong password is refused and the test password logs in", async () => {
    const wrong = await post("/api/admin/login", { password: "not-the-password" }, false);
    expect(wrong.status).toBe(401);
    expect((await wrong.json()).error).toBe("Incorrect password.");

    const right = await post("/api/admin/login", { password: TEST_ADMIN_PASSWORD }, false);
    expect(right.status).toBe(200);
    expect((await right.json()).ok).toBe(true);
  });

  test("GET /api/admin/me reports authenticated with a session and 401 without one", async () => {
    const authedMe = await authed("/api/admin/me");
    expect(authedMe.status).toBe(200);
    expect((await authedMe.json()).authenticated).toBe(true);

    const anonMe = await unauthed("/api/admin/me");
    expect(anonMe.status).toBe(401);
    expect((await anonMe.json()).authenticated).toBe(false);
  });
});

describe("new Stage 8 admin endpoints require auth", () => {
  const checks = [
    ["GET", "/api/admin/session/backups"],
    ["POST", "/api/admin/session/backups"],
    ["POST", "/api/admin/session/restore/preview"],
    ["POST", "/api/admin/session/restore/confirm"],
    ["GET", "/api/admin/plugins"],
    ["POST", "/api/admin/plugins/install/preview"],
    ["POST", "/api/admin/plugins/install/confirm"],
    ["POST", "/api/admin/plugins/testplugin/remove"],
    ["POST", "/api/admin/plugins/testplugin/reload"],
    ["POST", "/api/admin/plugins/testplugin/enabled"],
    ["GET", "/api/admin/bot/health"],
    ["GET", "/api/admin/languages"],
    ["PATCH", "/api/admin/groups/1234567890%40g.us"],
  ];

  for (const [method, pathName] of checks) {
    test(`${method} ${pathName} returns 401 without a session`, async () => {
      const res = await unauthed(pathName, {
        method,
        headers: { "content-type": "application/json" },
        body: method === "GET" ? undefined : JSON.stringify({}),
      });
      expect(res.status).toBe(401);
      expect((await res.json()).error).toBe("Unauthorized");
    });
  }
});

describe("GET /api/status db object shape", () => {
  test("public endpoint returns ok, store and an internally consistent AuthState breakdown", async () => {
    const auth = await getSharedAuthState();
    await auth.insertOne({ _id: "creds", value: credsValue(IDENTITY_3) });
    await auth.insertOne({ _id: "pre-key-1", value: "{}" });
    await auth.insertOne({ _id: "session-abc", value: "{}" });
    await auth.insertOne({ _id: "sender-key-9", value: "{}" });

    // No session needed: /api/status is public.
    const res = await unauthed("/api/status");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.db.ok).toBe(true);
    expect(body.db.store).toBe("mongodb");
    expect(typeof body.db.authState.total).toBe("number");
    expect(body.db.authState.total).toBeGreaterThan(0);
    expect(typeof body.db.authState.byType).toBe("object");
    const byTypeSum = Object.values(body.db.authState.byType).reduce((a, b) => a + b, 0);
    expect(byTypeSum).toBe(body.db.authState.total);
    expect(typeof body.connected).toBe("boolean");
    expect(typeof body.registered).toBe("boolean");
  });
});

describe("GET /api/admin/plugins", () => {
  test("lists mapped plugins without internals, and the allowlist sources", async () => {
    const stores = await getSharedPluginStores();
    await stores.plugins.upsert({
      _id: "hello",
      version: "1.2.0",
      description: "Says hello",
      category: "fun",
      author: "Someone",
      commands: ["hello"],
      status: "loaded",
      enabled: true,
      sourceUrl: `${DEFAULT_SOURCE_PREFIX}some-plugin/main/hello.js`,
      installedAt: "2026-12-07T10:00:00.000Z",
      file: "hello.js",
      sha256: "never-returned-checksum",
    });

    const res = await authed("/api/admin/plugins");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Array.isArray(body.plugins)).toBe(true);
    const plugin = body.plugins.find((p) => p.name === "hello");
    expect(plugin).toBeDefined();
    expect(plugin.version).toBe("1.2.0");
    expect(plugin.description).toBe("Says hello");
    expect(plugin.category).toBe("fun");
    expect(plugin.author).toBe("Someone");
    expect(plugin.commands).toEqual(["hello"]);
    expect(plugin.status).toBe("loaded");
    expect(plugin.enabled).toBe(true);
    expect(plugin.sourceUrl).toBe(`${DEFAULT_SOURCE_PREFIX}some-plugin/main/hello.js`);
    expect(plugin.installedAt).toBe("2026-12-07T10:00:00.000Z");
    // The panel gets the safe fields only: no checksum, no file path.
    expect(plugin).not.toHaveProperty("sha256");
    expect(plugin).not.toHaveProperty("file");
    // The default allowlist entry is seeded lazily on first read.
    expect(body.sources).toContain(DEFAULT_SOURCE_PREFIX);
  });
});

describe("POST /api/admin/plugins/install/preview", () => {
  test("refuses a source that is not on the allowlist", async () => {
    const res = await post("/api/admin/plugins/install/preview", {
      url: "https://evil.example.com/plugin.js",
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("not on the allowlist");
    expect(body).not.toHaveProperty("token");
  });

  test("refuses a non-HTTPS source", async () => {
    const res = await post("/api/admin/plugins/install/preview", {
      url: "http://example.com/plugin.js",
    });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("must use HTTPS");
  });

  test("refuses a missing URL", async () => {
    const res = await post("/api/admin/plugins/install/preview", {});
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("Give a plugin source URL.");
  });

  test("accepts a trusted source and returns a one-use token without downloading anything", async () => {
    const stores = await getSharedPluginStores();
    const before = JSON.stringify(await stores.plugins.list());
    const res = await post("/api/admin/plugins/install/preview", {
      url: `${DEFAULT_SOURCE_PREFIX}some-plugin/main/hello.js`,
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.name).toBe("hello");
    expect(body.url).toBe(`${DEFAULT_SOURCE_PREFIX}some-plugin/main/hello.js`);
    expect(body.file).toBe("plugins/hello.js");
    expect(typeof body.token).toBe("string");
    expect(body.token).toHaveLength(64);
    expect(body.warning).toContain("Only install code you trust");
    // The preview fetches nothing and installs nothing.
    const after = JSON.stringify(await stores.plugins.list());
    expect(after).toBe(before);
  });
});

describe("POST /api/admin/session/restore/preview", () => {
  test("refuses a backup from another device and writes nothing", async () => {
    // The live session in the shared store is device 5; the backup file
    // on disk is device 3. The file is only read, never written or
    // deleted.
    const backupPath = path.join(repoRoot, DEVICE3_BACKUP);
    await fs.access(backupPath);
    const auth = await getSharedAuthState();
    await auth.insertOne({ _id: "creds", value: credsValue(IDENTITY_5) });
    await auth.insertOne({ _id: "pre-key-1", value: "{}" });
    const before = await snapshotAuthState();

    const res = await post("/api/admin/session/restore/preview", { fileName: DEVICE3_BACKUP });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.matches).toBe(false);
    expect(body.fileName).toBe(DEVICE3_BACKUP);
    expect(body.backupIdentity).toBe(IDENTITY_3);
    expect(body.liveIdentity).toBe(IDENTITY_5);
    expect(body.message).toContain("Nothing was written");
    expect(body).not.toHaveProperty("token");

    // Nothing was written to the live session: same docs, same values.
    expect(await snapshotAuthState()).toBe(before);
  });

  test("refuses a file name that is not a bare backup file name", async () => {
    const res = await post("/api/admin/session/restore/preview", {
      fileName: "../authstate-backup-device3-1796671057107.json",
    });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("Give a backup file name");
  });

  test("reports a well-formed but missing backup file instead of crashing", async () => {
    const auth = await getSharedAuthState();
    await auth.insertOne({ _id: "creds", value: credsValue(IDENTITY_3) });
    const res = await post("/api/admin/session/restore/preview", {
      fileName: "authstate-backup-device3-1999999999999.json",
    });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("Could not read the backup file");
  });
});

describe("GET /api/admin/bot/health", () => {
  test("returns command counts by bucket and the recent error list", async () => {
    // The registry is filled by the loader at router import time.
    const { commandsReadyPromise } = await import("../utils/commandLoader.js");
    await commandsReadyPromise;

    const res = await authed("/api/admin/bot/health");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(typeof body.uptime).toBe("number");
    expect(typeof body.memory.heapUsed).toBe("number");
    expect(typeof body.connected).toBe("boolean");
    expect(typeof body.registered).toBe("boolean");
    expect(typeof body.commandCounts.files).toBe("number");
    expect(body.commandCounts.keys).toBeGreaterThan(0);
    expect(typeof body.commandCounts.byBucket.public).toBe("number");
    expect(typeof body.commandCounts.byBucket.members).toBe("number");
    expect(typeof body.commandCounts.byBucket.admins).toBe("number");
    expect(typeof body.commandCounts.byBucket.owner).toBe("number");
    expect(Array.isArray(body.recentErrors)).toBe(true);
  });
});

describe("GET /api/admin/languages", () => {
  test("returns the six supported languages and the English default", async () => {
    const res = await authed("/api/admin/languages");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.default).toBe("en");
    expect(body.languages).toEqual({
      en: "English",
      ha: "Hausa",
      fr: "Français",
      es: "Español",
      pt: "Português",
      hi: "हिन्दी",
    });
  });
});

describe("PATCH /api/admin/groups/:jid", () => {
  const jid = "1234567890@g.us";

  test("updates language, news and live-score flags on the group", async () => {
    const group = await getSharedGroup();
    await group.insertOne({ _id: jid, lang: "en", isNewsOn: false, isLiveScoreOn: false });

    const res = await authed(`/api/admin/groups/${encodeURIComponent(jid)}`, {
      method: "PATCH",
      body: JSON.stringify({ lang: "ha", isNewsOn: true, isLiveScoreOn: true }),
    });
    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
    const doc = await group.findOne({ _id: jid });
    expect(doc.lang).toBe("ha");
    expect(doc.isNewsOn).toBe(true);
    expect(doc.isLiveScoreOn).toBe(true);
  });

  test("refuses an unknown language code", async () => {
    const group = await getSharedGroup();
    await group.insertOne({ _id: jid, lang: "en" });
    const res = await authed(`/api/admin/groups/${encodeURIComponent(jid)}`, {
      method: "PATCH",
      body: JSON.stringify({ lang: "xx" }),
    });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("Unknown language code.");
    expect((await group.findOne({ _id: jid })).lang).toBe("en");
  });

  test("refuses a patch with no valid fields", async () => {
    const res = await authed(`/api/admin/groups/${encodeURIComponent(jid)}`, {
      method: "PATCH",
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("No valid fields");
  });
});
