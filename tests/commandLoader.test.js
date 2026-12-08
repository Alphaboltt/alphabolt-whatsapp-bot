// Loader tests: every command file loads, no duplicate keys, help menu builds,
// registry matches the loader maps.
//
// MongoDB handling: several command files import db helpers, and db/client.js
// connects to MongoDB on import. These tests must not need a live database,
// network, or WhatsApp connection, so the "mongodb" package is stubbed with
// mock.module before anything imports it. The stub pretends the connection
// succeeds and answers the import-time calls the bot makes (listCollections,
// createCollection, createIndex) with empty results. No real connection is
// ever attempted. As a second guard, run with MONGODB_KEY pointed at an
// unreachable host: db/client.js only reads that variable, and dotenv never
// overrides a variable that is already set.
import { describe, test, expect, mock } from "bun:test";

mock.module("mongodb", () => ({
  MongoClient: class FakeMongoClient {
    async connect() {
      return this;
    }
    db() {
      return {
        listCollections: () => ({ toArray: async () => [{ name: "AuthTable" }] }),
        createCollection: async () => ({}),
        collection: () => ({ createIndex: async () => ({}) }),
      };
    }
  },
  ServerApiVersion: { v1: "1" },
}));

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  commandsPublic,
  commandsMembers,
  commandsAdmins,
  commandsOwners,
  cmdToText,
  commandsReadyPromise,
} from "../utils/commandLoader.js";
import { commandRegistry } from "../utils/commandRegistry.js";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const bucketDirs = {
  public: "commands/public",
  members: "commands/group/members",
  admins: "commands/group/admins",
  owner: "commands/owner",
};
const bucketMaps = {
  public: commandsPublic,
  members: commandsMembers,
  admins: commandsAdmins,
  owner: commandsOwners,
};
// Ground truth from the Stage 1 audit, confirmed by loading the bot once,
// plus the Stage 3 logout command, the five Stage 4 plugin commands
// (install, reloadplugins, removeplugin in owner; plugins, plugininfo in
// public), the Stage 5 language command (language, lang in public), the
// ten Stage 5 group/automation commands and the twenty-two Stage 5
// feature commands, plus the two Stage 6 session commands (backup,
// restore in owner) and the dbcheck owner command:
// 155 command files, 284 distinct command/alias keys, zero duplicates.
const EXPECTED_FILES = { public: 28, members: 68, admins: 28, owner: 31 };
const EXPECTED_KEYS = { public: 58, members: 133, admins: 43, owner: 50 };

const countJsFiles = (dir) =>
  fs.readdirSync(path.join(repoRoot, dir)).filter((file) => file.endsWith(".js")).length;

// Independent tally: read every command file's own export instead of trusting
// the loader maps, so a loader bug cannot hide a duplicate or a missing file.
const tallyCommandFiles = async () => {
  const seen = new Map();
  const duplicates = [];
  let files = 0;
  for (const [bucket, dir] of Object.entries(bucketDirs)) {
    const fullDir = path.join(repoRoot, dir);
    for (const file of fs.readdirSync(fullDir).filter((name) => name.endsWith(".js"))) {
      files += 1;
      const module = await import(pathToFileURL(path.join(fullDir, file)).href);
      const info = module.default();
      expect(Array.isArray(info.cmd), `${file} must export a cmd array`).toBe(true);
      expect(typeof info.handler, `${file} must export a handler`).toBe("function");
      for (const key of info.cmd) {
        if (seen.has(key)) duplicates.push({ key, first: seen.get(key), second: `${bucket}/${file}` });
        else seen.set(key, `${bucket}/${file}`);
      }
    }
  }
  return { files, distinct: seen.size, duplicates };
};

describe("command loader", () => {
  test("all 155 command files load without error", async () => {
    await commandsReadyPromise;
    for (const [bucket, dir] of Object.entries(bucketDirs)) {
      expect(countJsFiles(dir)).toBe(EXPECTED_FILES[bucket]);
      expect(Object.keys(bucketMaps[bucket]).length).toBe(EXPECTED_KEYS[bucket]);
    }
    const menus = await cmdToText();
    expect(menus.publicCommands.length).toBe(EXPECTED_FILES.public);
    expect(menus.groupCommands.length).toBe(EXPECTED_FILES.members);
    expect(menus.adminCommands.length).toBe(EXPECTED_FILES.admins);
    expect(menus.ownerCommands.length).toBe(EXPECTED_FILES.owner);
    for (const map of Object.values(bucketMaps)) {
      for (const handler of Object.values(map)) {
        expect(typeof handler).toBe("function");
      }
    }
    // Loading every command file takes ~5s, over Bun's 5s default timeout.
  }, 10_000);

  test("no duplicate command or alias registration", async () => {
    await commandsReadyPromise;
    const { files, distinct, duplicates } = await tallyCommandFiles();
    expect(files).toBe(155);
    expect(duplicates).toEqual([]);
    expect(distinct).toBe(284);
    const loaderTotal =
      Object.keys(commandsPublic).length +
      Object.keys(commandsMembers).length +
      Object.keys(commandsAdmins).length +
      Object.keys(commandsOwners).length;
    expect(loaderTotal).toBe(284);
    expect(distinct).toBe(loaderTotal);
  });

  test("help menu builds without error", async () => {
    const menus = await cmdToText();
    expect(Object.keys(menus).sort()).toEqual(
      ["adminCommands", "directCommands", "groupCommands", "ownerCommands", "publicCommands"].sort(),
    );
    const all = [
      ...menus.publicCommands,
      ...menus.groupCommands,
      ...menus.adminCommands,
      ...menus.ownerCommands,
    ];
    expect(all.length).toBe(155);
    for (const entry of all) {
      expect(Array.isArray(entry.cmd)).toBe(true);
      expect(entry.cmd.length).toBeGreaterThan(0);
      expect(typeof entry.desc).toBe("string");
      expect(typeof entry.usage).toBe("string");
      expect(typeof entry.section).toBe("string");
    }
    expect(menus.directCommands).toBe(menus.publicCommands);
  });

  test("Stage 4 plugin commands appear in the help menu, in the right buckets", async () => {
    const menus = await cmdToText();
    const findDetail = (list, key) => list.find((entry) => entry.cmd.includes(key));
    // Owner bucket, owner section: install, reloadplugins, removeplugin.
    for (const key of ["install", "reloadplugins", "removeplugin"]) {
      const entry = findDetail(menus.ownerCommands, key);
      expect(entry, `${key} should be in the owner help menu`).toBeDefined();
      expect(entry.section).toBe("owner");
      expect(typeof entry.desc).toBe("string");
      expect(typeof entry.usage).toBe("string");
    }
    // Public bucket, tools section: plugins, plugininfo.
    for (const key of ["plugins", "plugininfo"]) {
      const entry = findDetail(menus.publicCommands, key);
      expect(entry, `${key} should be in the public help menu`).toBeDefined();
      expect(entry.section).toBe("tools");
    }
    // The rename did not clobber the existing group admin command: -remove
    // (with aliases kick/ban) is still the member-removal command.
    const removeEntry = findDetail(menus.adminCommands, "remove");
    expect(removeEntry).toBeDefined();
    expect(removeEntry.cmd).toEqual(expect.arrayContaining(["remove", "kick", "ban"]));
    expect(commandRegistry.lookup("removeplugin")).toEqual({
      bucket: "owner",
      handler: commandsOwners.removeplugin,
    });
    expect(commandRegistry.lookup("remove").bucket).toBe("admins");
  });

  test("Stage 5 language command appears in the help menu, in the public bucket", async () => {
    const menus = await cmdToText();
    const entry = menus.publicCommands.find((e) => e.cmd.includes("language"));
    expect(entry, "language should be in the public help menu").toBeDefined();
    expect(entry.cmd).toEqual(expect.arrayContaining(["language", "lang"]));
    expect(entry.section).toBe("tools");
    expect(typeof entry.desc).toBe("string");
    expect(typeof entry.usage).toBe("string");
    expect(commandRegistry.lookup("language")).toEqual({
      bucket: "public",
      handler: commandsPublic.language,
    });
    expect(commandRegistry.lookup("lang")).toEqual({
      bucket: "public",
      handler: commandsPublic.language,
    });
  });
});

describe("registry matches loader maps", () => {
  test("registry list, get and count match the loader", async () => {
    await commandsReadyPromise;
    for (const [bucket, map] of Object.entries(bucketMaps)) {
      expect([...commandRegistry.list(bucket)].sort()).toEqual(Object.keys(map).sort());
      for (const key of Object.keys(map)) {
        expect(commandRegistry.get(bucket, key)).toBe(map[key]);
      }
      expect(commandRegistry.count(bucket)).toBe(Object.keys(map).length);
    }
    expect(commandRegistry.count()).toBe(284);
    // The loader exports the registry's own live objects, so a later
    // registration is visible to the dispatcher without a reload.
    expect(commandsPublic).toBe(commandRegistry.commands.public);
    expect(commandsMembers).toBe(commandRegistry.commands.members);
    expect(commandsAdmins).toBe(commandRegistry.commands.admins);
    expect(commandsOwners).toBe(commandRegistry.commands.owner);
  });

  test("registry lookup follows dispatcher order", async () => {
    await commandsReadyPromise;
    const found = commandRegistry.lookup("help");
    expect(found).toEqual({ bucket: "public", handler: commandsPublic.help });
    expect(commandRegistry.lookup("no-such-command")).toBeUndefined();
  });
});
