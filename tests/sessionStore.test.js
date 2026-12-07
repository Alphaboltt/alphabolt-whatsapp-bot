// Session store tests (Stage 6): pluggable MongoDB / file session storage.
// See DATABASE-AND-SESSION-STORAGE.md for the design.
//
// Safety rules for this file:
// - db/client.js is mocked at the module level (the module the code
//   actually reads from) with an in-memory fake AuthState collection.
//   The guard test below proves the mock is active: if the real module
//   were loaded instead, the guard would see a real MongoClient, not the
//   mock sentinel. Never mock the "mongodb" package here — that does not
//   intercept the bare specifier and caused a live-session wipe in
//   Stage 3. Follow the exact pattern in tests/i18n.test.js.
// - Nothing here touches the live MongoDB, the live bot, or the network.
//   File-store tests use fresh temp dirs under os.tmpdir() and remove
//   them afterwards. No real session material is used: creds and keys
//   are fabricated fixtures.
// - process.env SESSION_STORE / SESSION_STORE_PATH / SESSION_ID are
//   changed by some tests and restored after each test.
import { describe, test, expect, mock, beforeEach, afterEach } from "bun:test";

const makeCollection = () => {
  const docs = new Map();
  const updateOne = async (filter, update, options) => {
    let doc = docs.get(filter?._id);
    if (!doc) {
      if (!options?.upsert) return { matchedCount: 0, modifiedCount: 0 };
      doc = { _id: filter._id };
      docs.set(filter._id, doc);
    }
    if (update?.$set) Object.assign(doc, update.$set);
    return { matchedCount: 1, modifiedCount: 1 };
  };
  return {
    __docs: docs,
    findOne: async (query) => {
      const doc = docs.get(query?._id);
      return doc ? { ...doc } : null;
    },
    find: (query) => {
      const ids = query?._id?.$in || [];
      const found = ids
        .map((id) => docs.get(id))
        .filter(Boolean)
        .map((d) => ({ ...d }));
      return { toArray: async () => found };
    },
    updateOne,
    bulkWrite: async (ops) => {
      for (const op of ops) {
        if (op.updateOne) {
          await updateOne(op.updateOne.filter, op.updateOne.update, { upsert: true });
        } else if (op.deleteOne) {
          docs.delete(op.deleteOne.filter?._id);
        }
      }
      return {};
    },
    deleteMany: async () => {
      const count = docs.size;
      docs.clear();
      return { deletedCount: count };
    },
    countDocuments: async () => docs.size,
    aggregate: () => ({
      toArray: async () => {
        const byType = {};
        for (const id of docs.keys()) {
          const type = String(id).split("-")[0];
          byType[type] = (byType[type] || 0) + 1;
        }
        return Object.entries(byType).map(([type, count]) => ({ _id: type, count }));
      },
    }),
  };
};

mock.module("../db/client.js", () => {
  const collections = { AuthState: makeCollection() };
  const fakeClient = {
    __mockDbClient: true,
    __collections: collections,
    __reset: () => {
      for (const c of Object.values(collections)) c.__docs.clear();
    },
    db: () => ({
      collection: (name) => collections[name] || makeCollection(),
    }),
  };
  return { default: fakeClient };
});

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import mdClient from "../db/client.js";
import {
  createSessionStore,
  useSessionAuthState,
  resolveSessionStoreName,
  resolveSessionStorePath,
} from "../utils/sessionStore.js";
import {
  useFileAuthState,
  clearFileAuthState,
  getFileAuthStateStats,
  writeFileAtomic,
} from "../utils/fileSessionStore.js";
import {
  useMongoDBAuthState,
  clearMongoDBAuthState,
  getAuthStateStats,
} from "../core/auth.js";
import { encodeSessionBundle } from "../utils/sessionBundle.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const savedEnv = {
  SESSION_STORE: process.env.SESSION_STORE,
  SESSION_STORE_PATH: process.env.SESSION_STORE_PATH,
  SESSION_ID: process.env.SESSION_ID,
};

const restoreEnv = () => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
};

const tempDirs = [];
const makeTempDir = async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "alphabolt-session-test-"));
  tempDirs.push(dir);
  return dir;
};

beforeEach(async () => {
  restoreEnv();
  mdClient.__reset();
});

afterEach(async () => {
  restoreEnv();
  // Let any cleanup() flush still in flight finish before the temp dirs
  // go away, so a late write cannot fail against a removed directory.
  await sleep(150);
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

// BufferJSON.reviver turns {type:"Buffer",data:[...]} back into a real
// Buffer, which toEqual() does not consider equal to a plain object.
const expectBufferBytes = (value, bytes) => {
  expect(Buffer.isBuffer(value)).toBe(true);
  expect([...value]).toEqual(bytes);
};

// Fabricated fixtures only: no real session material.
const testMeId = "15550001111@s.whatsapp.net";
const validCreds = () => ({
  registered: true,
  me: { id: testMeId, name: "Test Bot" },
  noiseKey: { type: "Buffer", data: [1, 2, 3, 4] },
  signedIdentityKey: { type: "Buffer", data: [5, 6, 7, 8] },
  platform: "test",
});
const validSessionId = () =>
  encodeSessionBundle({
    v: 1,
    creds: validCreds(),
    keys: {
      "pre-key-1": { type: "Buffer", data: [9, 10] },
      "session-abc": { session: "fixture" },
    },
  });

describe("guard: mocks are actually active", () => {
  test("db/client.js resolves to the mock, never the live client", async () => {
    const mod = await import("../db/client.js");
    expect(mod.default?.__mockDbClient).toBe(true);
    expect(mdClient.__mockDbClient).toBe(true);
  });

  test("the fake AuthState collection is empty at the start of each test", () => {
    expect(mdClient.__collections.AuthState.__docs.size).toBe(0);
  });
});

describe("env selection", () => {
  test("mongodb is the default when SESSION_STORE is unset", () => {
    delete process.env.SESSION_STORE;
    expect(resolveSessionStoreName()).toBe("mongodb");
    expect(createSessionStore().name).toBe("mongodb");
  });

  test("file is selected when SESSION_STORE=file", () => {
    process.env.SESSION_STORE = "file";
    expect(resolveSessionStoreName()).toBe("file");
    expect(createSessionStore().name).toBe("file");
  });

  test("the value is case-insensitive and trims whitespace", () => {
    process.env.SESSION_STORE = "  FILE  ";
    expect(createSessionStore().name).toBe("file");
    process.env.SESSION_STORE = "MongoDB";
    expect(createSessionStore().name).toBe("mongodb");
  });

  test("an unknown SESSION_STORE fails loudly instead of guessing", () => {
    process.env.SESSION_STORE = "redis";
    expect(() => resolveSessionStoreName()).toThrow(/Unknown SESSION_STORE/);
    expect(() => createSessionStore()).toThrow(/Unknown SESSION_STORE/);
  });

  test("SESSION_STORE_PATH is honoured, defaulting to data/session", async () => {
    const dir = await makeTempDir();
    process.env.SESSION_STORE = "file";
    process.env.SESSION_STORE_PATH = dir;
    const store = createSessionStore();
    expect(store.name).toBe("file");
    expect(store.path).toBe(dir);
    expect(resolveSessionStorePath()).toBe(dir);

    delete process.env.SESSION_STORE_PATH;
    expect(resolveSessionStorePath()).toBe(path.resolve("data/session"));
  });

  test("explicit options beat the environment", async () => {
    const dir = await makeTempDir();
    process.env.SESSION_STORE = "mongodb";
    expect(createSessionStore({ store: "file", path: dir }).name).toBe("file");
    expect(createSessionStore({ store: "file", path: dir }).path).toBe(dir);
    process.env.SESSION_STORE = "file";
    expect(createSessionStore({ store: "mongodb" }).name).toBe("mongodb");
  });
});

// The same scenario, run against both stores. A store passes when creds
// and keys survive a fresh instance, a null set deletes a key, and the
// buffered non-critical keys land after cleanup.
const runParityScenario = async (makeAuth) => {
  const auth = await makeAuth();
  try {
    auth.state.creds.me = { id: testMeId };
    await auth.saveCreds();
    await auth.state.keys.set({
      "pre-key": { 1: { type: "Buffer", data: [9, 10] } },
      session: { abc: { session: "fixture" } },
      "sender-key": { xyz: { key: "fixture" } },
      "app-state-sync-key": { k1: { timestamp: 123 } },
    });
    // Critical keys are readable immediately.
    expectBufferBytes((await auth.state.keys.get("pre-key", ["1"]))["1"], [9, 10]);
    expect((await auth.state.keys.get("session", ["abc"])).abc).toEqual({
      session: "fixture",
    });
    // A buffered non-critical key is readable before the flush too.
    const sync = await auth.state.keys.get("app-state-sync-key", ["k1"]);
    expect(sync.k1).toBeTruthy();
    expect(typeof sync.k1).toBe("object");

    // Baileys null means delete: the key must be gone, not resurrected.
    await auth.state.keys.set({ "pre-key": { 1: null } });
    expect((await auth.state.keys.get("pre-key", ["1"]))["1"]).toBeNull();
  } finally {
    auth.cleanup();
  }
  await sleep(200);

  const fresh = await makeAuth();
  try {
    expect(fresh.state.creds.me?.id).toBe(testMeId);
    expect((await fresh.state.keys.get("pre-key", ["1"]))["1"]).toBeNull();
    expect((await fresh.state.keys.get("session", ["abc"])).abc).toEqual({
      session: "fixture",
    });
    expect((await fresh.state.keys.get("sender-key", ["xyz"])).xyz).toEqual({
      key: "fixture",
    });
    // The buffered key landed on disk / in the database after cleanup.
    expect((await fresh.state.keys.get("app-state-sync-key", ["k1"])).k1).toBeTruthy();
  } finally {
    fresh.cleanup();
  }
};

describe("interface parity: MongoDB store (fake) vs file store", () => {
  test("MongoDB store round-trips creds and keys across instances", async () => {
    await runParityScenario(() => useSessionAuthState({ store: "mongodb" }));
  });

  test("file store round-trips creds and keys across instances", async () => {
    const dir = await makeTempDir();
    await runParityScenario(() => useFileAuthState(dir));
  });

  test("both stores expose the same shape", async () => {
    const dir = await makeTempDir();
    const mongo = await useSessionAuthState({ store: "mongodb" });
    const file = await useFileAuthState(dir);
    try {
      for (const auth of [mongo, file]) {
        expect(typeof auth.state.creds).toBe("object");
        expect(typeof auth.state.keys.get).toBe("function");
        expect(typeof auth.state.keys.set).toBe("function");
        expect(typeof auth.saveCreds).toBe("function");
        expect(typeof auth.cleanup).toBe("function");
      }
    } finally {
      mongo.cleanup();
      file.cleanup();
    }
  });

  test("both stores count and clear with the same result shape", async () => {
    const dir = await makeTempDir();
    const mongo = await useSessionAuthState({ store: "mongodb" });
    const file = await useFileAuthState(dir);
    try {
      await mongo.state.keys.set({ "pre-key": { 1: { v: 1 } } });
      await file.state.keys.set({ "pre-key": { 1: { v: 1 } } });
      await mongo.saveCreds();
      await file.saveCreds();
      const mongoStats = await createSessionStore({ store: "mongodb" }).getStats();
      const fileStats = await createSessionStore({ store: "file", path: dir }).getStats();
      expect(mongoStats.total).toBe(2);
      expect(mongoStats.byType).toEqual({ creds: 1, pre: 1 });
      expect(fileStats.total).toBe(2);
      expect(fileStats.byType).toEqual({ creds: 1, pre: 1 });
      expect(await createSessionStore({ store: "mongodb" }).clear()).toBe(2);
      expect(await createSessionStore({ store: "file", path: dir }).clear()).toBe(2);
      expect((await createSessionStore({ store: "mongodb" }).getStats()).total).toBe(0);
      expect((await createSessionStore({ store: "file", path: dir }).getStats()).total).toBe(0);
    } finally {
      mongo.cleanup();
      file.cleanup();
    }
  });
});

describe("file store layout and atomic writes", () => {
  test("one file per key, named after the key", async () => {
    const dir = await makeTempDir();
    const auth = await useFileAuthState(dir);
    try {
      auth.state.creds.me = { id: testMeId };
      await auth.saveCreds();
      await auth.state.keys.set({ "pre-key": { 1: { v: 1 } } });
      const names = (await fs.readdir(dir)).sort();
      expect(names).toEqual(["creds.json", "pre-key-1.json"]);
      expect(JSON.parse(await fs.readFile(path.join(dir, "creds.json"), "utf8")).me.id).toBe(
        testMeId,
      );
    } finally {
      auth.cleanup();
    }
  });

  test("writeFileAtomic leaves an exact file and no temp files behind", async () => {
    const dir = await makeTempDir();
    await writeFileAtomic(dir, "creds.json", '{"a":1}');
    expect(await fs.readFile(path.join(dir, "creds.json"), "utf8")).toBe('{"a":1}');
    expect((await fs.readdir(dir)).filter((n) => n.includes(".tmp-"))).toEqual([]);
    await writeFileAtomic(dir, "creds.json", '{"a":2}');
    expect(await fs.readFile(path.join(dir, "creds.json"), "utf8")).toBe('{"a":2}');
    expect((await fs.readdir(dir)).filter((n) => n.includes(".tmp-"))).toEqual([]);
  });

  test("a torn temp file from a simulated crash is ignored and cleaned up", async () => {
    const dir = await makeTempDir();
    const auth = await useFileAuthState(dir);
    try {
      auth.state.creds.me = { id: testMeId };
      await auth.saveCreds();
      await auth.state.keys.set({ "pre-key": { 1: { v: 1 } } });
    } finally {
      auth.cleanup();
    }
    // Simulate a crash mid-write: half a JSON value in a temp file, with
    // the real files still holding the last good values.
    await fs.writeFile(path.join(dir, ".creds.json.tmp-999-abcdef"), '{"me":{"id":"1555', "utf8");
    await fs.writeFile(path.join(dir, ".pre-key-1.json.tmp-999-abcdef"), '{"v":', "utf8");

    const fresh = await useFileAuthState(dir);
    try {
      expect(fresh.state.creds.me?.id).toBe(testMeId);
      expect((await fresh.state.keys.get("pre-key", ["1"]))["1"]).toEqual({ v: 1 });
      const names = await fs.readdir(dir);
      expect(names.filter((n) => n.includes(".tmp-"))).toEqual([]);
      expect(names.sort()).toEqual(["creds.json", "pre-key-1.json"]);
    } finally {
      fresh.cleanup();
    }
  });

  test("concurrent writes never leave a partial file", async () => {
    const dir = await makeTempDir();
    const auth = await useFileAuthState(dir);
    try {
      await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          auth.state.keys.set({ session: { [`k${i}`]: { n: i } } }),
        ),
      );
      auth.cleanup();
      await sleep(200);
      for (let i = 0; i < 20; i++) {
        const raw = await fs.readFile(path.join(dir, `session-k${i}.json`), "utf8");
        expect(JSON.parse(raw)).toEqual({ n: i });
      }
    } finally {
      auth.cleanup();
    }
  });

  test("an unsafe key name is refused loudly", async () => {
    const dir = await makeTempDir();
    const auth = await useFileAuthState(dir);
    try {
      await expect(auth.state.keys.set({ "../evil": { 1: { v: 1 } } })).rejects.toThrow(
        /unsafe session key/,
      );
      expect(await fs.readdir(dir)).toEqual([]);
    } finally {
      auth.cleanup();
    }
  });

  test("a corrupt creds file fails loudly at startup", async () => {
    const dir = await makeTempDir();
    await fs.writeFile(path.join(dir, "creds.json"), "{not json", "utf8");
    await expect(useFileAuthState(dir)).rejects.toThrow(/creds file is corrupt/);
  });

  test("a corrupt key file is quarantined and treated as missing", async () => {
    const dir = await makeTempDir();
    const auth = await useFileAuthState(dir);
    try {
      await auth.state.keys.set({ "pre-key": { 1: { v: 1 } } });
    } finally {
      auth.cleanup();
    }
    await fs.writeFile(path.join(dir, "pre-key-1.json"), "{broken", "utf8");
    const fresh = await useFileAuthState(dir);
    try {
      expect((await fresh.state.keys.get("pre-key", ["1"]))["1"]).toBeNull();
      const names = await fs.readdir(dir);
      expect(names.some((n) => n.startsWith("pre-key-1.json.corrupt-"))).toBe(true);
      expect(names).not.toContain("pre-key-1.json");
    } finally {
      fresh.cleanup();
    }
  });
});

describe("SESSION_ID import into the file store", () => {
  test("a valid bundle is imported only when no creds exist", async () => {
    const dir = await makeTempDir();
    process.env.SESSION_ID = validSessionId();
    const auth = await useFileAuthState(dir);
    try {
      expect(auth.state.creds.me?.id).toBe(testMeId);
      expect(auth.state.creds.registered).toBe(true);
      expectBufferBytes((await auth.state.keys.get("pre-key", ["1"]))["1"], [9, 10]);
      expect((await auth.state.keys.get("session", ["abc"])).abc).toEqual({
        session: "fixture",
      });
    } finally {
      auth.cleanup();
    }
  });

  test("an existing session is never overwritten by SESSION_ID", async () => {
    const dir = await makeTempDir();
    const first = await useFileAuthState(dir);
    try {
      first.state.creds.me = { id: "15550009999@s.whatsapp.net" };
      first.state.creds.registered = true;
      await first.saveCreds();
    } finally {
      first.cleanup();
    }
    process.env.SESSION_ID = validSessionId();
    const second = await useFileAuthState(dir);
    try {
      expect(second.state.creds.me?.id).toBe("15550009999@s.whatsapp.net");
    } finally {
      second.cleanup();
    }
  });

  test("an invalid bundle is refused and nothing is written", async () => {
    const dir = await makeTempDir();
    process.env.SESSION_ID = "ALPHABOLT~e30="; // "{}": decodes but is not a bundle
    const auth = await useFileAuthState(dir);
    try {
      expect(auth.state.creds.registered).toBe(false);
      expect(await fs.readdir(dir)).toEqual([]);
    } finally {
      auth.cleanup();
    }
  });

  test("a non-ALPHABOLT~ SESSION_ID is ignored", async () => {
    const dir = await makeTempDir();
    process.env.SESSION_ID = "OTHER~abc";
    const auth = await useFileAuthState(dir);
    try {
      expect(auth.state.creds.registered).toBe(false);
      expect(await fs.readdir(dir)).toEqual([]);
    } finally {
      auth.cleanup();
    }
  });
});

describe("core/auth.js wiring", () => {
  test("useMongoDBAuthState still works through the factory (fake MongoDB)", async () => {
    delete process.env.SESSION_STORE;
    const auth = await useMongoDBAuthState();
    try {
      auth.state.creds.me = { id: testMeId };
      await auth.saveCreds();
      await auth.state.keys.set({ "pre-key": { 7: { v: 7 } } });
      expect((await auth.state.keys.get("pre-key", ["7"]))["7"]).toEqual({ v: 7 });
    } finally {
      auth.cleanup();
    }
    const fresh = await useMongoDBAuthState();
    try {
      expect(fresh.state.creds.me?.id).toBe(testMeId);
    } finally {
      fresh.cleanup();
    }
  });

  test("useMongoDBAuthState honours SESSION_STORE=file", async () => {
    const dir = await makeTempDir();
    process.env.SESSION_STORE = "file";
    process.env.SESSION_STORE_PATH = dir;
    const auth = await useMongoDBAuthState();
    try {
      auth.state.creds.me = { id: testMeId };
      await auth.saveCreds();
    } finally {
      auth.cleanup();
    }
    expect(await fs.readFile(path.join(dir, "creds.json"), "utf8")).toContain(testMeId);
    expect(mdClient.__collections.AuthState.__docs.size).toBe(0);
  });

  test("clearMongoDBAuthState and getAuthStateStats work on the fake", async () => {
    const auth = await useMongoDBAuthState();
    try {
      await auth.state.keys.set({ "pre-key": { 1: { v: 1 } } });
      await auth.saveCreds();
    } finally {
      auth.cleanup();
    }
    const stats = await getAuthStateStats();
    expect(stats.total).toBe(2);
    expect(stats.byType).toEqual({ creds: 1, pre: 1 });
    expect(await clearMongoDBAuthState()).toBe(2);
    expect((await getAuthStateStats()).total).toBe(0);
  });

  test("useSessionAuthState is the same entry point as useMongoDBAuthState", async () => {
    delete process.env.SESSION_STORE;
    const auth = await useSessionAuthState();
    try {
      auth.state.creds.me = { id: testMeId };
      await auth.saveCreds();
    } finally {
      auth.cleanup();
    }
    expect(mdClient.__collections.AuthState.__docs.get("creds")).toBeTruthy();
  });
});

describe("file store clear and stats", () => {
  test("clear removes session files and reports the count; stats go to zero", async () => {
    const dir = await makeTempDir();
    const auth = await useFileAuthState(dir);
    try {
      auth.state.creds.me = { id: testMeId };
      await auth.saveCreds();
      await auth.state.keys.set({ "pre-key": { 1: { v: 1 } } });
    } finally {
      auth.cleanup();
    }
    const before = await getFileAuthStateStats(dir);
    expect(before.total).toBe(2);
    expect(before.byType).toEqual({ creds: 1, pre: 1 });
    expect(await clearFileAuthState(dir)).toBe(2);
    expect((await getFileAuthStateStats(dir)).total).toBe(0);
    expect(await fs.readdir(dir)).toEqual([]);
  });

  test("clear and stats on a missing directory are safe", async () => {
    const dir = path.join(await makeTempDir(), "does-not-exist");
    expect(await clearFileAuthState(dir)).toBe(0);
    expect(await getFileAuthStateStats(dir)).toEqual({ total: 0, byType: {}, path: dir });
  });
});
