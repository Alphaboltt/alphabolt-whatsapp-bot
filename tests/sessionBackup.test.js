// Session backup tests (Stage 6).
//
// Safety rules for this file:
// - db/client.js is mocked at the module level (the module the code
//   actually reads from) with an in-memory fake: AuthState is a plain
//   Map, and find/findOne/bulkWrite behave like MongoDB. The guard test
//   below proves the mock is active: if the real module were loaded
//   instead, the guard would see a real MongoClient, not the mock
//   sentinel. Never mock the "mongodb" package here , that does not
//   intercept the bare specifier and caused a live-session wipe in
//   Stage 3. Follow the exact pattern in tests/i18n.test.js.
// - Nothing here touches the live MongoDB, the live bot, or the network.
//   Backups are written to temp dirs only, and deleted afterwards.
import { describe, test, expect, mock, beforeEach, afterEach } from "bun:test";

mock.module("../db/client.js", () => {
  const makeCollection = () => {
    const docs = new Map();
    return {
      __docs: docs,
      // createIndex and find().sort() are stubs so that, if this mock
      // ever leaks into another test file in the same bun test run
      // (Bun shares module registries across test files), command files
      // that call them at import time still load. They are not used by
      // the backup/restore code under test.
      createIndex: async () => ({}),
      find: (query = {}, options = {}) => {
        const run = async () => {
          let list = [...docs.values()];
          if (query?._id?.$in) {
            const wanted = new Set(query._id.$in);
            list = list.filter((d) => wanted.has(d._id));
          } else if (typeof query?._id === "string") {
            list = list.filter((d) => d._id === query._id);
          }
          if (options?.projection) list = list.map((d) => ({ _id: d._id }));
          return list.map((d) => ({ ...d }));
        };
        return { toArray: run, sort: () => ({ toArray: run }) };
      },
      findOne: async (query) => {
        const doc = docs.get(query?._id);
        return doc ? { ...doc } : null;
      },
      countDocuments: async () => docs.size,
      bulkWrite: async (ops) => {
        let insertedCount = 0;
        for (const op of ops || []) {
          if (op.insertOne?.document) {
            docs.set(op.insertOne.document._id, { ...op.insertOne.document });
            insertedCount += 1;
          }
          if (op.updateOne) {
            const id = op.updateOne.filter?._id;
            const existing = docs.get(id) || { _id: id };
            if (op.updateOne.update?.$set) Object.assign(existing, op.updateOne.update.$set);
            docs.set(id, existing);
          }
          if (op.deleteOne) docs.delete(op.deleteOne.filter?._id);
        }
        return { insertedCount };
      },
      insertOne: async (doc) => {
        docs.set(doc._id, { ...doc });
        return { insertedId: doc._id };
      },
      updateOne: async (filter, update) => {
        const doc = docs.get(filter?._id);
        if (!doc) return { matchedCount: 0, modifiedCount: 0 };
        if (update?.$set) Object.assign(doc, update.$set);
        return { matchedCount: 1, modifiedCount: 1 };
      },
    };
  };
  const collections = { AuthState: makeCollection() };
  const fakeClient = {
    __mockDbClient: true,
    __collections: collections,
    __reset: () => {
      for (const c of Object.values(collections)) c.__docs.clear();
    },
    db: () => ({
      listCollections: () => ({ toArray: async () => [{ name: "AuthTable" }] }),
      createCollection: async () => ({}),
      collection: (name) => collections[name] || makeCollection(),
    }),
  };
  return { default: fakeClient };
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  BACKUP_FORMAT,
  BACKUP_FORMAT_VERSION,
  MAX_BACKUPS,
  buildBackupFileName,
  createSessionBackup,
  deviceNumberFromIdentity,
  extractIdentityFromDocs,
} from "../utils/sessionBackup.js";

const DEVICE3 = "15519003377:3@s.whatsapp.net";
const DEVICE2 = "15519003377:2@s.whatsapp.net";

const getFakeDb = async () => (await import("../db/client.js")).default;
const getAuth = async () => (await getFakeDb()).__collections.AuthState;

const credsDoc = (identity) => ({
  _id: "creds",
  value: JSON.stringify({
    me: { id: identity },
    registered: true,
    noiseKey: { type: "Buffer", data: [1, 2, 3] },
    signedIdentityKey: { type: "Buffer", data: [4, 5, 6] },
  }),
});
const keyDoc = (id) => ({ _id: id, value: JSON.stringify({ key: id }) });

let tmpDir = null;
const makeTmpDir = () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "session-backup-test-"));
  return tmpDir;
};

beforeEach(async () => {
  (await getFakeDb()).__reset();
  makeTmpDir();
});

afterEach(() => {
  if (tmpDir) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    tmpDir = null;
  }
});

const listBackups = (dir) =>
  fs.readdirSync(dir).filter((f) => f.startsWith("authstate-backup-device"));

describe("guard: mocks are actually active", () => {
  test("db/client.js resolves to the mock, never the live client", async () => {
    const mod = await import("../db/client.js");
    expect(mod.default?.__mockDbClient).toBe(true);
  });

  test("the fake AuthState collection is empty at the start of each test", async () => {
    expect((await getAuth()).__docs.size).toBe(0);
  });
});

describe("extractIdentityFromDocs / deviceNumberFromIdentity", () => {
  test("reads the identity from the creds document", () => {
    expect(extractIdentityFromDocs([keyDoc("pre-key-1"), credsDoc(DEVICE3)])).toBe(DEVICE3);
  });

  test("refuses when there is no creds document", () => {
    expect(() => extractIdentityFromDocs([keyDoc("pre-key-1")])).toThrow("identity is unknown");
  });

  test("refuses when the creds value is not readable JSON", () => {
    expect(() => extractIdentityFromDocs([{ _id: "creds", value: "{not json" }])).toThrow(
      "identity is unknown",
    );
  });

  test("refuses when the creds have no account identity", () => {
    expect(() =>
      extractIdentityFromDocs([{ _id: "creds", value: JSON.stringify({ registered: true }) }]),
    ).toThrow("no account identity");
  });

  test("device number comes from the identity", () => {
    expect(deviceNumberFromIdentity(DEVICE3)).toBe(3);
    expect(deviceNumberFromIdentity(DEVICE2)).toBe(2);
  });

  test("device number throws when the identity carries none", () => {
    expect(() => deviceNumberFromIdentity("someone@s.whatsapp.net")).toThrow("device number");
  });

  test("backup filename carries the device number and timestamp", () => {
    expect(buildBackupFileName(DEVICE3, 1796700000000)).toBe(
      "authstate-backup-device3-1796700000000.json",
    );
  });
});

describe("createSessionBackup", () => {
  test("metadata records identity and count, documents are stored", async () => {
    const auth = await getAuth();
    auth.__docs.set("creds", credsDoc(DEVICE3));
    auth.__docs.set("pre-key-1", keyDoc("pre-key-1"));
    auth.__docs.set("session-abc", keyDoc("session-abc"));
    auth.__docs.set("app-state-sync-key-x", keyDoc("app-state-sync-key-x"));

    const result = await createSessionBackup({
      collection: auth,
      backupDir: tmpDir,
      now: 1796700000000,
    });

    expect(result.fileName).toBe("authstate-backup-device3-1796700000000.json");
    expect(result.identity).toBe(DEVICE3);
    expect(result.documentCount).toBe(4);
    expect(result.createdAt).toBe(new Date(1796700000000).toISOString());
    const parsed = JSON.parse(fs.readFileSync(path.join(tmpDir, result.fileName), "utf8"));
    expect(parsed.format).toBe(BACKUP_FORMAT);
    expect(parsed.formatVersion).toBe(BACKUP_FORMAT_VERSION);
    expect(parsed.identity).toBe(DEVICE3);
    expect(parsed.deviceNumber).toBe(3);
    expect(parsed.documentCount).toBe(4);
    expect(parsed.createdAt).toBe(result.createdAt);
    expect(parsed.storeType).toBe("mongodb");
    expect(parsed.documents).toHaveLength(4);
    expect(parsed.documents.map((d) => d._id).sort()).toEqual([
      "app-state-sync-key-x",
      "creds",
      "pre-key-1",
      "session-abc",
    ]);
    // The header carries only identity, counts and dates: no key
    // material lives outside the documents array itself.
    expect(Object.keys(parsed).sort()).toEqual(
      [
        "createdAt",
        "deviceNumber",
        "documentCount",
        "documents",
        "format",
        "formatVersion",
        "identity",
        "storeType",
      ].sort(),
    );
  });

  test("refuses when the identity cannot be read, and writes no file", async () => {
    const auth = await getAuth();
    auth.__docs.set("pre-key-1", keyDoc("pre-key-1"));
    await expect(createSessionBackup({ collection: auth, backupDir: tmpDir })).rejects.toThrow(
      "identity is unknown",
    );
    expect(fs.readdirSync(tmpDir)).toHaveLength(0);
  });

  test("fails loudly when the file cannot be written", async () => {
    const auth = await getAuth();
    auth.__docs.set("creds", credsDoc(DEVICE3));
    await expect(
      createSessionBackup({ collection: auth, backupDir: path.join(tmpDir, "no-such-dir") }),
    ).rejects.toThrow("Could not save the session backup");
  });

  test("rotation keeps the newest 5 backups", async () => {
    const auth = await getAuth();
    auth.__docs.set("creds", credsDoc(DEVICE3));
    const base = 1796700000000;
    for (let i = 0; i < 7; i += 1) {
      await createSessionBackup({ collection: auth, backupDir: tmpDir, now: base + i * 1000 });
    }
    expect(listBackups(tmpDir).sort()).toEqual(
      [2, 3, 4, 5, 6].map((i) => `authstate-backup-device3-${base + i * 1000}.json`).sort(),
    );
    expect(listBackups(tmpDir)).toHaveLength(MAX_BACKUPS);
  });

  test("rotation never deletes the only backup for a device identity", async () => {
    const auth = await getAuth();
    const base = 1796700000000;
    // One device 2 backup, the oldest file in the directory.
    auth.__docs.set("creds", credsDoc(DEVICE2));
    const device2 = await createSessionBackup({
      collection: auth,
      backupDir: tmpDir,
      now: base,
    });
    // Six device 3 backups after it: rotation would normally keep only 5.
    auth.__docs.set("creds", credsDoc(DEVICE3));
    for (let i = 1; i <= 6; i += 1) {
      await createSessionBackup({ collection: auth, backupDir: tmpDir, now: base + i * 1000 });
    }
    // The device 2 backup survives as that device's only copy; the
    // oldest device 3 backup is the one that gets deleted.
    expect(fs.existsSync(path.join(tmpDir, device2.fileName))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, `authstate-backup-device3-${base + 1000}.json`))).toBe(false);
    expect(listBackups(tmpDir)).toHaveLength(6);
  });

  test("rotation leaves older backup files alone", async () => {
    const auth = await getAuth();
    auth.__docs.set("creds", credsDoc(DEVICE3));
    // A legacy backup file (bare array, no metadata header) predating
    // this format must never be deleted by rotation.
    const legacy = path.join(tmpDir, "authstate-backup-1796592076007.json");
    fs.writeFileSync(legacy, JSON.stringify([credsDoc(DEVICE2)]));
    const base = 1796700000000;
    for (let i = 0; i < 7; i += 1) {
      await createSessionBackup({ collection: auth, backupDir: tmpDir, now: base + i * 1000 });
    }
    expect(fs.existsSync(legacy)).toBe(true);
    expect(JSON.parse(fs.readFileSync(legacy, "utf8"))).toHaveLength(1);
  });
});
