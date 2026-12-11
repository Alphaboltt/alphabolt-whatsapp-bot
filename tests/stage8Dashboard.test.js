// Stage 8 dashboard backend tests: file-store session backups and the
// backup listing the Session panel uses.
//
// Safety rules for this file:
// - db/client.js is mocked at the module level (the module the code
//   actually reads from). Nothing here touches the live MongoDB, the
//   live bot, or the network. Session dirs and backup files live in
//   temp dirs only, and are deleted afterwards.
// - No test writes to the repo root, data/, or any authstate-backup
//   file on disk.
import { describe, test, expect, mock, beforeEach, afterEach } from "bun:test";

mock.module("../db/client.js", () => {
  // db() stub so that, if this mock ever leaks into another test file in
  // the same bun test run (Bun shares module registries across test
  // files), command files that call mdClient.db() at import time still
  // load instead of failing with "mdClient.db is not a function".
  const makeCollection = () => ({
    createIndex: async () => ({}),
    find: () => ({ toArray: async () => [], sort: () => ({ toArray: async () => [] }) }),
    findOne: async () => null,
    insertOne: async () => ({}),
    updateOne: async () => ({ modifiedCount: 0 }),
    deleteOne: async () => ({}),
    countDocuments: async () => 0,
  });
  return {
    default: {
      __mockDbClient: true,
      db: () => ({
        listCollections: () => ({ toArray: async () => [] }),
        createCollection: async () => ({}),
        collection: () => makeCollection(),
      }),
    },
  };
});

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BufferJSON } from "baileys";
import {
  createFileSessionBackup,
  listSessionBackups,
  readLiveFileIdentity,
  readSessionDirDocs,
  restoreFileSessionBackup,
} from "../utils/sessionFileBackup.js";

const IDENTITY_3 = "15519003377:3@s.whatsapp.net";
const IDENTITY_5 = "15519003377:5@s.whatsapp.net";

const credsValue = (identity) =>
  JSON.stringify({ me: { id: identity }, registered: true }, BufferJSON.replacer);

let tmpRoot;

beforeEach(async () => {
  tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "stage8-"));
});

afterEach(async () => {
  await fs.rm(tmpRoot, { recursive: true, force: true });
});

const makeSessionDir = async (name, identity, keys = ["pre-key-1", "session-abc"]) => {
  const dir = path.join(tmpRoot, name);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, "creds.json"), credsValue(identity), "utf8");
  for (const key of keys) {
    await fs.writeFile(
      path.join(dir, `${key}.json`),
      JSON.stringify({ v: key }, BufferJSON.replacer),
      "utf8",
    );
  }
  return dir;
};

describe("listSessionBackups", () => {
  test("lists new-format and legacy backups with metadata only, newest first", async () => {
    const dir = path.join(tmpRoot, "backups");
    await fs.mkdir(dir, { recursive: true });
    // New-format backup, newest.
    await fs.writeFile(
      path.join(dir, "authstate-backup-device3-1796671057107.json"),
      JSON.stringify({
        format: "alphabolt-authstate-backup",
        formatVersion: 1,
        identity: IDENTITY_3,
        deviceNumber: 3,
        documentCount: 1693,
        createdAt: "2026-12-07T19:17:37.107Z",
        storeType: "mongodb",
        documents: [{ _id: "creds", value: "SECRET-NEVER-RETURNED" }],
      }),
      "utf8",
    );
    // Legacy bare-array backup, older (mtime older).
    await fs.writeFile(
      path.join(dir, "authstate-backup-1796323065233.json"),
      JSON.stringify([{ _id: "creds", value: credsValue(IDENTITY_3) }]),
      "utf8",
    );
    // A non-backup file is ignored, and so is an unreadable backup.
    await fs.writeFile(path.join(dir, "notes.txt"), "hello", "utf8");
    await fs.writeFile(path.join(dir, "authstate-backup-broken.json"), "{not json", "utf8");
    // Pin mtimes so the newest-first order is deterministic: the header
    // date of the new-format file is Dec 7, and the legacy and broken
    // files fall back to mtime.
    await fs.utimes(path.join(dir, "authstate-backup-device3-1796671057107.json"), new Date("2026-12-07T19:17:37.107Z"), new Date("2026-12-07T19:17:37.107Z"));
    await fs.utimes(path.join(dir, "authstate-backup-1796323065233.json"), new Date("2026-12-06T00:00:00.000Z"), new Date("2026-12-06T00:00:00.000Z"));
    await fs.utimes(path.join(dir, "authstate-backup-broken.json"), new Date("2026-12-05T00:00:00.000Z"), new Date("2026-12-05T00:00:00.000Z"));

    const listed = await listSessionBackups(dir);
    expect(listed).toHaveLength(3);
    expect(listed[0].fileName).toBe("authstate-backup-device3-1796671057107.json");
    expect(listed[0].identity).toBe(IDENTITY_3);
    expect(listed[0].documentCount).toBe(1693);
    expect(listed[0].createdAt).toBe("2026-12-07T19:17:37.107Z");
    expect(listed[0].storeType).toBe("mongodb");
    expect(listed[0]).not.toHaveProperty("documents");
    const legacy = listed.find((b) => b.fileName === "authstate-backup-1796323065233.json");
    expect(legacy.format).toBe("legacy");
    expect(legacy.identity).toBe(IDENTITY_3);
    expect(legacy.documentCount).toBe(1);
    const broken = listed.find((b) => b.fileName === "authstate-backup-broken.json");
    expect(broken.format).toBe("unreadable");
    expect(broken.identity).toBeNull();
  });

  test("returns an empty list when the directory does not exist", async () => {
    expect(await listSessionBackups(path.join(tmpRoot, "nope"))).toEqual([]);
  });
});

describe("createFileSessionBackup", () => {
  test("writes a new-format backup with storeType file", async () => {
    const sessionDir = await makeSessionDir("session", IDENTITY_3);
    const backupDir = path.join(tmpRoot, "backups");
    await fs.mkdir(backupDir, { recursive: true });
    const result = await createFileSessionBackup({
      sessionDir,
      backupDir,
      now: 1796671057107,
    });
    expect(result.fileName).toBe("authstate-backup-device3-1796671057107.json");
    expect(result.identity).toBe(IDENTITY_3);
    expect(result.documentCount).toBe(3);
    const saved = JSON.parse(
      await fs.readFile(path.join(backupDir, result.fileName), "utf8"),
    );
    expect(saved.format).toBe("alphabolt-authstate-backup");
    expect(saved.storeType).toBe("file");
    expect(saved.documents).toHaveLength(3);
    expect(saved.documents.map((d) => d._id).sort()).toEqual([
      "creds",
      "pre-key-1",
      "session-abc",
    ]);
  });

  test("refuses when the session identity cannot be read", async () => {
    const dir = path.join(tmpRoot, "empty-session");
    await fs.mkdir(dir, { recursive: true });
    await expect(
      createFileSessionBackup({ sessionDir: dir, backupDir: tmpRoot }),
    ).rejects.toThrow("identity is unknown");
  });
});

describe("readLiveFileIdentity", () => {
  test("reads the identity from creds.json", async () => {
    const dir = await makeSessionDir("session", IDENTITY_3);
    const live = await readLiveFileIdentity(dir);
    expect(live.identity).toBe(IDENTITY_3);
    expect(typeof live.credsValue).toBe("string");
  });

  test("throws when creds.json is missing", async () => {
    const dir = path.join(tmpRoot, "no-creds");
    await fs.mkdir(dir, { recursive: true });
    await expect(readLiveFileIdentity(dir)).rejects.toThrow("no saved creds");
  });
});

describe("restoreFileSessionBackup", () => {
  test("restores only missing documents and never touches creds", async () => {
    const sourceDir = await makeSessionDir("source", IDENTITY_3, [
      "pre-key-1",
      "session-abc",
      "sender-key-9",
    ]);
    const backupDir = path.join(tmpRoot, "backups");
    await fs.mkdir(backupDir, { recursive: true });
    const { fileName } = await createFileSessionBackup({
      sessionDir: sourceDir,
      backupDir,
      now: 1796671057107,
    });

    // Target has the same identity and only one of the keys. The
    // restore must add the other two and leave the target creds file
    // byte-identical.
    const targetDir = await makeSessionDir("target", IDENTITY_3, ["pre-key-1"]);
    const targetCredsBefore = await fs.readFile(path.join(targetDir, "creds.json"), "utf8");
    const result = await restoreFileSessionBackup({
      sessionDir: targetDir,
      backupPath: path.join(backupDir, fileName),
    });
    expect(result.ok).toBe(true);
    expect(result.identity).toBe(IDENTITY_3);
    expect(result.insertedCount).toBe(2);
    expect(result.skippedCount).toBe(2); // creds + the key already present
    expect(result.credsUnchanged).toBe(true);
    expect(result.liveTotalAfter).toBe(4);
    const targetCredsAfter = await fs.readFile(path.join(targetDir, "creds.json"), "utf8");
    expect(targetCredsAfter).toBe(targetCredsBefore);
    const docs = await readSessionDirDocs(targetDir);
    expect(docs.map((d) => d._id).sort()).toEqual([
      "creds",
      "pre-key-1",
      "sender-key-9",
      "session-abc",
    ]);
  });

  test("restoring twice inserts nothing the second time", async () => {
    const sourceDir = await makeSessionDir("source", IDENTITY_3);
    const backupDir = path.join(tmpRoot, "backups");
    await fs.mkdir(backupDir, { recursive: true });
    const { fileName } = await createFileSessionBackup({
      sessionDir: sourceDir,
      backupDir,
      now: 1796671057107,
    });
    const targetDir = await makeSessionDir("target", IDENTITY_3, []);
    const first = await restoreFileSessionBackup({
      sessionDir: targetDir,
      backupPath: path.join(backupDir, fileName),
    });
    expect(first.insertedCount).toBe(2);
    const second = await restoreFileSessionBackup({
      sessionDir: targetDir,
      backupPath: path.join(backupDir, fileName),
    });
    expect(second.insertedCount).toBe(0);
    expect(second.ok).toBe(true);
  });

  test("refuses a backup from another device and writes nothing", async () => {
    const sourceDir = await makeSessionDir("source", IDENTITY_5);
    const backupDir = path.join(tmpRoot, "backups");
    await fs.mkdir(backupDir, { recursive: true });
    const { fileName } = await createFileSessionBackup({
      sessionDir: sourceDir,
      backupDir,
      now: 1796671057107,
    });
    const targetDir = await makeSessionDir("target", IDENTITY_3, []);
    const before = await readSessionDirDocs(targetDir);
    await expect(
      restoreFileSessionBackup({ sessionDir: targetDir, backupPath: path.join(backupDir, fileName) }),
    ).rejects.toThrow("Identities must match exactly");
    const after = await readSessionDirDocs(targetDir);
    expect(after).toEqual(before);
  });
});
