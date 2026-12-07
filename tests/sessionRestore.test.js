// Guarded session restore tests (Stage 6).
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
//   Backup files are written to temp dirs only, and deleted afterwards.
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
} from "../utils/sessionBackup.js";
import {
  getLiveIdentity,
  hashValue,
  readBackupFile,
  restoreSessionBackup,
} from "../utils/sessionRestore.js";

const DEVICE3 = "15519003377:3@s.whatsapp.net";
const DEVICE2 = "15519003377:2@s.whatsapp.net";

const getFakeDb = async () => (await import("../db/client.js")).default;
const getAuth = async () => (await getFakeDb()).__collections.AuthState;

const credsDoc = (identity, marker = "live") => ({
  _id: "creds",
  value: JSON.stringify({
    me: { id: identity },
    registered: true,
    noiseKey: { type: "Buffer", data: [1, 2, 3] },
    signedIdentityKey: { type: "Buffer", data: [4, 5, 6] },
    marker,
  }),
});
const keyDoc = (id, marker = "v1") => ({ _id: id, value: JSON.stringify({ key: id, marker }) });

const backupPayload = (identity, documents, extra = {}) => ({
  format: BACKUP_FORMAT,
  formatVersion: BACKUP_FORMAT_VERSION,
  identity,
  deviceNumber: 3,
  documentCount: documents.length,
  createdAt: new Date(1796700000000).toISOString(),
  storeType: "mongodb",
  documents,
  ...extra,
});

let tmpDir = null;

beforeEach(async () => {
  (await getFakeDb()).__reset();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "session-restore-test-"));
});

afterEach(() => {
  if (tmpDir) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    tmpDir = null;
  }
});

const writeBackup = (name, content) => {
  const filePath = path.join(tmpDir, name);
  fs.writeFileSync(filePath, typeof content === "string" ? content : JSON.stringify(content));
  return filePath;
};

const seedLive = async (docs) => {
  const auth = await getAuth();
  for (const doc of docs) auth.__docs.set(doc._id, { ...doc });
  return auth;
};

describe("guard: mocks are actually active", () => {
  test("db/client.js resolves to the mock, never the live client", async () => {
    const mod = await import("../db/client.js");
    expect(mod.default?.__mockDbClient).toBe(true);
  });

  test("the fake AuthState collection is empty at the start of each test", async () => {
    expect((await getAuth()).__docs.size).toBe(0);
  });
});

describe("readBackupFile", () => {
  test("reads the header identity and documents of a new-format backup", async () => {
    const file = writeBackup(
      "authstate-backup-device3-1796700000000.json",
      backupPayload(DEVICE3, [credsDoc(DEVICE3), keyDoc("pre-key-1")]),
    );
    const parsed = await readBackupFile(file);
    expect(parsed.identity).toBe(DEVICE3);
    expect(parsed.documentCount).toBe(2);
    expect(parsed.documents).toHaveLength(2);
    expect(parsed.formatVersion).toBe(BACKUP_FORMAT_VERSION);
  });

  test("refuses a file that is not valid JSON", async () => {
    const file = writeBackup("bad.json", "{not json");
    await expect(readBackupFile(file)).rejects.toThrow("not valid JSON");
  });

  test("refuses a file with no identity anywhere in it", async () => {
    const file = writeBackup(
      "no-identity.json",
      backupPayload(DEVICE3, [keyDoc("pre-key-1")], { identity: "" }),
    );
    await expect(readBackupFile(file)).rejects.toThrow("no session identity recorded");
  });

  test("refuses when the header identity disagrees with its own creds", async () => {
    const file = writeBackup(
      "inconsistent.json",
      backupPayload(DEVICE3, [credsDoc(DEVICE2), keyDoc("pre-key-1")]),
    );
    await expect(readBackupFile(file)).rejects.toThrow("inconsistent");
  });

  test("a legacy array backup takes its identity from its creds document", async () => {
    const file = writeBackup("legacy.json", [credsDoc(DEVICE2), keyDoc("pre-key-1")]);
    const parsed = await readBackupFile(file);
    expect(parsed.identity).toBe(DEVICE2);
    expect(parsed.documents).toHaveLength(2);
  });

  test("a legacy array backup with no creds identity is refused", async () => {
    const file = writeBackup("legacy-no-creds.json", [keyDoc("pre-key-1")]);
    await expect(readBackupFile(file)).rejects.toThrow("no session identity recorded");
  });
});

describe("getLiveIdentity", () => {
  test("reads the live identity from the creds document", async () => {
    const auth = await seedLive([credsDoc(DEVICE3)]);
    const live = await getLiveIdentity(auth);
    expect(live.identity).toBe(DEVICE3);
    expect(live.credsValue).toBe(credsDoc(DEVICE3, "live").value);
  });

  test("refuses when the live store has no creds", async () => {
    const auth = await seedLive([keyDoc("pre-key-1")]);
    await expect(getLiveIdentity(auth)).rejects.toThrow("no saved creds");
  });
});

describe("restoreSessionBackup", () => {
  test("refuses a mismatched identity and writes nothing", async () => {
    const auth = await seedLive([credsDoc(DEVICE3), keyDoc("pre-key-1", "live")]);
    const file = writeBackup(
      "authstate-backup-device2-1796700000000.json",
      backupPayload(DEVICE2, [credsDoc(DEVICE2), keyDoc("pre-key-9")]),
    );
    await expect(restoreSessionBackup({ collection: auth, backupPath: file })).rejects.toThrow(
      `Restore refused: the backup belongs to ${DEVICE2} but the live session is ${DEVICE3}`,
    );
    // Nothing was written: same documents, same values.
    expect(auth.__docs.size).toBe(2);
    expect(auth.__docs.get("pre-key-1").value).toBe(keyDoc("pre-key-1", "live").value);
    expect(auth.__docs.has("pre-key-9")).toBe(false);
  });

  test("inserts only absent docs and never overwrites creds or existing keys", async () => {
    const auth = await seedLive([credsDoc(DEVICE3, "live"), keyDoc("pre-key-1", "live")]);
    const file = writeBackup(
      "authstate-backup-device3-1796700000000.json",
      backupPayload(DEVICE3, [
        credsDoc(DEVICE3, "backup"),
        keyDoc("pre-key-1", "backup"),
        keyDoc("pre-key-2"),
        keyDoc("session-abc"),
      ]),
    );
    const result = await restoreSessionBackup({ collection: auth, backupPath: file });

    expect(result.ok).toBe(true);
    expect(result.identity).toBe(DEVICE3);
    expect(result.insertedCount).toBe(2);
    expect(result.skippedCount).toBe(2);
    expect(result.totalInBackup).toBe(4);
    expect(result.liveTotalAfter).toBe(4);
    // The live creds and the existing key are byte-identical to before.
    expect(auth.__docs.get("creds").value).toBe(credsDoc(DEVICE3, "live").value);
    expect(auth.__docs.get("pre-key-1").value).toBe(keyDoc("pre-key-1", "live").value);
    // The two missing keys were added.
    expect(auth.__docs.has("pre-key-2")).toBe(true);
    expect(auth.__docs.has("session-abc")).toBe(true);
  });

  test("verifies the live creds hash before and after", async () => {
    const auth = await seedLive([credsDoc(DEVICE3, "live")]);
    const file = writeBackup(
      "authstate-backup-device3-1796700000000.json",
      backupPayload(DEVICE3, [credsDoc(DEVICE3, "live"), keyDoc("pre-key-7")]),
    );
    const before = hashValue(credsDoc(DEVICE3, "live").value);
    const result = await restoreSessionBackup({ collection: auth, backupPath: file });
    expect(result.credsHashBefore).toBe(before);
    expect(result.credsHashAfter).toBe(before);
    expect(result.credsUnchanged).toBe(true);
    expect(result.message).toContain("The live creds are unchanged.");
  });

  test("restoring an identical backup inserts nothing and still verifies", async () => {
    const auth = await seedLive([credsDoc(DEVICE3, "live"), keyDoc("pre-key-1", "live")]);
    const file = writeBackup(
      "authstate-backup-device3-1796700000000.json",
      backupPayload(DEVICE3, [credsDoc(DEVICE3, "live"), keyDoc("pre-key-1", "live")]),
    );
    const result = await restoreSessionBackup({ collection: auth, backupPath: file });
    expect(result.ok).toBe(true);
    expect(result.insertedCount).toBe(0);
    expect(result.liveTotalAfter).toBe(2);
  });

  test("a legacy array backup from the wrong device is refused, nothing written", async () => {
    // The exact 2026-12-07 scenario: device 2 backup files on disk
    // against a device 3 live session.
    const auth = await seedLive([credsDoc(DEVICE3, "live")]);
    const file = writeBackup("authstate-backup-1796587170386.json", [
      credsDoc(DEVICE2),
      keyDoc("pre-key-9"),
    ]);
    await expect(restoreSessionBackup({ collection: auth, backupPath: file })).rejects.toThrow(
      "Restore refused",
    );
    expect(auth.__docs.size).toBe(1);
    expect(auth.__docs.has("pre-key-9")).toBe(false);
  });

  test("a legacy array backup from the right device restores its missing keys", async () => {
    const auth = await seedLive([credsDoc(DEVICE3, "live")]);
    const file = writeBackup("legacy-device3.json", [credsDoc(DEVICE3, "live"), keyDoc("pre-key-5")]);
    const result = await restoreSessionBackup({ collection: auth, backupPath: file });
    expect(result.ok).toBe(true);
    expect(result.insertedCount).toBe(1);
    expect(auth.__docs.has("pre-key-5")).toBe(true);
  });

  test("refuses when the live session has no creds to match against", async () => {
    const auth = await seedLive([keyDoc("pre-key-1")]);
    const file = writeBackup(
      "authstate-backup-device3-1796700000000.json",
      backupPayload(DEVICE3, [credsDoc(DEVICE3), keyDoc("pre-key-2")]),
    );
    await expect(restoreSessionBackup({ collection: auth, backupPath: file })).rejects.toThrow(
      "no saved creds",
    );
    expect(auth.__docs.size).toBe(1);
  });

  test("refuses when no backup path is given", async () => {
    const auth = await seedLive([credsDoc(DEVICE3)]);
    await expect(restoreSessionBackup({ collection: auth })).rejects.toThrow("No backup file");
  });
});
