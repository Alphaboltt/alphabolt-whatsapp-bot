// Plugin system tests (Stage 4). See PLUGIN-SYSTEM.md for the design.
//
// Safety rules for this file:
// - Every test uses createMemoryStores() and a fresh temp plugins directory
//   under os.tmpdir(). Nothing here touches the live MongoDB, the live
//   plugins/ directory, or the live bot session.
// - Network is never used: installs go through an injected fake fetch that
//   returns local fixture source from tests/fixtures/.
// - db/client.js is mocked at the module level (the module the code actually
//   reads). The guard test below proves the mock is active: if the real
//   module were loaded instead, the guard would see a real MongoClient,
//   not the mock sentinel. Never mock the "mongodb" package here — that
//   does not intercept the bare specifier and caused a live-session wipe
//   in Stage 3.
import { describe, test, expect, mock, afterEach } from "bun:test";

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
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  PluginManager,
  createMemoryStores,
  buildPluginContext,
  sha256,
  normalizeSourceUrl,
  isSourceAllowed,
  scanSource,
  parsePluginHeader,
  detectDependencies,
  findMissingDependencies,
  validatePluginModule,
  DEFAULT_SOURCE_PREFIX,
} from "../utils/pluginManager.js";
import { CommandRegistry } from "../utils/commandRegistry.js";

const fixturesDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
const ALLOWED_URL = "https://raw.githubusercontent.com/WealthFinanceT/alphabolt-whatsapp-bot/plugins/hello.js";

const readFixture = (name) => fs.readFile(path.join(fixturesDir, name), "utf8");

// A fake fetch that serves local fixture source and records every call, so
// tests can prove the injected fetch (not the network) was actually used.
const fakeFetch = (sourceByUrl) => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    const source = sourceByUrl[url] ?? sourceByUrl["*"];
    if (source === undefined) return { ok: false, status: 404, text: async () => "" };
    return { ok: true, status: 200, text: async () => source };
  };
  return { fetchImpl, calls };
};

// Fresh, fully isolated plugin environment per test: memory stores, a fresh
// registry (so no test can see another test's commands, or the live bot's),
// and a temp plugins directory.
const tmpDirs = [];
const makeEnv = async () => {
  const pluginsDir = await fs.mkdtemp(path.join(os.tmpdir(), "alphabolt-plugin-test-"));
  tmpDirs.push(pluginsDir);
  const stores = createMemoryStores();
  const registry = new CommandRegistry();
  const manager = new PluginManager({ stores, registry, pluginsDir });
  return { pluginsDir, stores, registry, manager };
};

afterEach(async () => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

const installFixture = async (manager, stores, fixture, name, url = ALLOWED_URL) => {
  const source = await readFixture(fixture);
  const { fetchImpl, calls } = fakeFetch({ "*": source });
  const manifest = await manager.installPluginFromSource({
    url,
    name,
    fetchImpl,
    stores,
  });
  return { manifest, source, fetchImpl, calls };
};

// Invoke a registered command the way the dispatcher does: the wrapped
// handler receives (sock, msg, from, args, msgInfoObj). Returns the list of
// messages the handler tried to send.
const invoke = async (registry, bucket, key, { args = [], senderName = "Tester" } = {}) => {
  const handler = registry.get(bucket, key);
  expect(typeof handler, `expected ${bucket}/${key} to be registered`).toBe("function");
  const sent = [];
  const msgInfoObj = {
    sendMessageWTyping: async (jid, message, options) => {
      sent.push({ jid, message, options });
      return { id: "fake-msg-id" };
    },
    prefix: "-",
    senderJid: "123@s.whatsapp.net",
    updateName: senderName,
    isGroup: false,
  };
  const msg = { key: { remoteJid: "123@s.whatsapp.net" }, pushName: senderName };
  await handler({}, msg, "123@s.whatsapp.net", args, msgInfoObj);
  return sent;
};

describe("guard: mocks and fakes are actually active", () => {
  test("db/client.js resolves to the mock, never the live client", async () => {
    const mod = await import("../db/client.js");
    expect(mod.default?.__mockDbClient).toBe(true);
  });

  test("install uses the injected fake fetch, never the network", async () => {
    const { manager, stores } = await makeEnv();
    const source = await readFixture("hello.js");
    const { fetchImpl, calls } = fakeFetch({ "*": source });
    await manager.installPluginFromSource({
      url: ALLOWED_URL,
      name: "hello",
      fetchImpl,
      stores,
    });
    expect(calls).toEqual([ALLOWED_URL]);
  });
});

describe("pure helpers", () => {
  test("sha256 matches the known vector", () => {
    expect(sha256("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  test("normalizeSourceUrl converts GitHub blob and Gist URLs to raw", () => {
    expect(
      normalizeSourceUrl("https://github.com/WealthFinanceT/repo/blob/main/plugins/hello.js"),
    ).toBe("https://raw.githubusercontent.com/WealthFinanceT/repo/main/plugins/hello.js");
    expect(normalizeSourceUrl("https://gist.github.com/someone/abc123")).toBe(
      "https://gist.githubusercontent.com/someone/abc123/raw",
    );
    expect(normalizeSourceUrl(ALLOWED_URL)).toBe(ALLOWED_URL);
  });

  test("normalizeSourceUrl rejects non-HTTPS, non-.js and non-file URLs", () => {
    expect(() => normalizeSourceUrl("http://example.com/x.js")).toThrow("HTTPS");
    expect(() => normalizeSourceUrl("https://example.com/x.txt")).toThrow(".js");
    expect(() => normalizeSourceUrl("https://github.com/owner/repo")).toThrow("blob");
    expect(() => normalizeSourceUrl("not a url")).toThrow("valid URL");
  });

  test("isSourceAllowed matches URL prefixes only", () => {
    expect(isSourceAllowed(ALLOWED_URL, [DEFAULT_SOURCE_PREFIX])).toBe(true);
    expect(isSourceAllowed("https://raw.githubusercontent.com/evil/x.js", [DEFAULT_SOURCE_PREFIX])).toBe(false);
    expect(isSourceAllowed(ALLOWED_URL, [])).toBe(false);
    expect(isSourceAllowed(ALLOWED_URL, null)).toBe(false);
  });

  test("scanSource rejects banned patterns and passes clean source", () => {
    expect(scanSource("const x = process.env.SECRET;")).toEqual({
      ok: false,
      pattern: "process.env",
      error: expect.stringContaining("process.env"),
    });
    expect(scanSource("require('child_process')").ok).toBe(false);
    expect(scanSource("eval('1')").ok).toBe(false);
    expect(scanSource("export default () => ({ cmd: ['hi'] });").ok).toBe(true);
  });

  test("parsePluginHeader reads the @plugin comment block", async () => {
    const header = parsePluginHeader(await readFixture("hello.js"));
    expect(header).toMatchObject({
      name: "hello",
      version: "1.0.0",
      description: "Say hello",
      author: "test",
      category: "fun",
    });
    expect(parsePluginHeader("no header here")).toEqual({});
  });

  test("detectDependencies ignores built-ins and relative imports", () => {
    const source = [
      `import fs from "node:fs";`,
      `import helper from "./helper.js";`,
      `import axios from "axios";`,
      `import "definitely-not-a-real-package-xyz";`,
    ].join("\n");
    expect(detectDependencies(source).sort()).toEqual([
      "axios",
      "definitely-not-a-real-package-xyz",
    ]);
  });

  test("findMissingDependencies reports only unresolvable packages", () => {
    expect(findMissingDependencies(["definitely-not-a-real-package-xyz"])).toEqual([
      "definitely-not-a-real-package-xyz",
    ]);
    expect(findMissingDependencies([])).toEqual([]);
  });

  test("validatePluginModule rejects every malformed shape", async () => {
    const noExport = await import(pathToFileURL(path.join(fixturesDir, "no-default-export.js")).href);
    expect(validatePluginModule(noExport).ok).toBe(false);
    expect(validatePluginModule(noExport).error).toMatch("default-export");

    const noCmd = await import(pathToFileURL(path.join(fixturesDir, "no-cmd.js")).href);
    expect(validatePluginModule(noCmd).ok).toBe(false);
    expect(validatePluginModule(noCmd).error).toMatch("cmd");

    const noHandler = await import(pathToFileURL(path.join(fixturesDir, "no-handler.js")).href);
    expect(validatePluginModule(noHandler).ok).toBe(false);
    expect(validatePluginModule(noHandler).error).toMatch("handler");

    expect(validatePluginModule({ default: () => { throw new Error("kaboom"); } }).ok).toBe(false);
    expect(validatePluginModule({ default: () => ({ cmd: ["UPPER"], handler: () => {} }) }).ok).toBe(false);
    expect(validatePluginModule({ default: () => ({ cmd: [], handler: () => {} }) }).ok).toBe(false);

    const hello = await import(pathToFileURL(path.join(fixturesDir, "hello.js")).href);
    const valid = validatePluginModule(hello);
    expect(valid.ok).toBe(true);
    expect(valid.cmdInfo.cmd).toEqual(["hello", "hi"]);
  });
});

describe("install from a local fixture source", () => {
  test("installs, writes the file, records the manifest and registers commands", async () => {
    const { manager, stores, registry, pluginsDir } = await makeEnv();
    const { manifest, source } = await installFixture(manager, stores, "hello.js", "hello");

    expect(manifest._id).toBe("hello");
    expect(manifest.status).toBe("loaded");
    expect(manifest.enabled).toBe(true);
    expect(manifest.commands).toEqual(["hello", "hi"]);
    expect(manifest.version).toBe("1.0.0");
    expect(manifest.sha256).toBe(sha256(source));
    expect(manifest.sourceUrl).toBe(ALLOWED_URL);

    const written = await fs.readFile(path.join(pluginsDir, "hello.js"), "utf8");
    expect(written).toBe(source);

    expect(registry.get("public", "hello")).toBeDefined();
    expect(registry.get("public", "hi")).toBeDefined();
    const details = registry.listDetails("public");
    expect(details.some((d) => d.cmd.includes("hello"))).toBe(true);

    const sent = await invoke(registry, "public", "hello");
    expect(sent).toHaveLength(1);
    expect(sent[0].jid).toBe("123@s.whatsapp.net");
    expect(sent[0].message.text).toBe("Hello Tester!");
  });

  test("installing the same plugin twice replaces it cleanly", async () => {
    const { manager, stores, registry } = await makeEnv();
    await installFixture(manager, stores, "hello.js", "hello");
    await installFixture(manager, stores, "hello.js", "hello");
    expect(registry.count("public")).toBe(2); // hello + hi, not doubled
    const sent = await invoke(registry, "public", "hi");
    expect(sent[0].message.text).toBe("Hello Tester!");
  });
});

describe("trust rules", () => {
  test("untrusted source is rejected before anything is fetched", async () => {
    const { manager, stores, registry } = await makeEnv();
    const source = await readFixture("hello.js");
    const { fetchImpl, calls } = fakeFetch({ "*": source });
    await expect(
      manager.installPluginFromSource({
        url: "https://raw.githubusercontent.com/evil-org/evil/main/evil.js",
        name: "hello",
        fetchImpl,
        stores,
      }),
    ).rejects.toThrow("not on the allowlist");
    expect(calls).toEqual([]); // nothing fetched at all
    expect(await stores.plugins.get("hello")).toBeNull();
    expect(registry.get("public", "hello")).toBeUndefined();
  });

  test("a source added to the allowlist can then be installed from", async () => {
    const { manager, stores, registry } = await makeEnv();
    const prefix = "https://raw.githubusercontent.com/OtherOrg/";
    await manager.addSource(prefix, "tester", stores);
    expect(await manager.listSources(stores)).toContain(prefix);
    expect(await manager.listSources(stores)).toContain(DEFAULT_SOURCE_PREFIX);
    const { manifest } = await installFixture(
      manager,
      stores,
      "hello.js",
      "hello",
      `${prefix}repo/main/hello.js`,
    );
    expect(manifest.status).toBe("loaded");
    expect(registry.get("public", "hello")).toBeDefined();
    await manager.removeSource(prefix, stores);
    expect(await manager.listSources(stores)).not.toContain(prefix);
  });

  test("banned patterns are rejected at install time", async () => {
    const { manager, stores } = await makeEnv();
    const source = await readFixture("banned.js");
    const { fetchImpl } = fakeFetch({ "*": source });
    await expect(
      manager.installPluginFromSource({ url: ALLOWED_URL, name: "sneaky", fetchImpl, stores }),
    ).rejects.toThrow('banned pattern "process.env"');
    expect(await stores.plugins.get("sneaky")).toBeNull();
  });

  test("missing dependencies refuse the install and are reported", async () => {
    const { manager, stores } = await makeEnv();
    const source = await readFixture("missing-dep.js");
    const { fetchImpl } = fakeFetch({ "*": source });
    await expect(
      manager.installPluginFromSource({ url: ALLOWED_URL, name: "needy", fetchImpl, stores }),
    ).rejects.toThrow("definitely-not-a-real-package-xyz");
    expect(await stores.plugins.get("needy")).toBeNull();
  });

  test("malformed plugins are refused and leave no manifest or file", async () => {
    const { manager, stores, pluginsDir } = await makeEnv();
    for (const [fixture, name] of [
      ["no-default-export.js", "bad1"],
      ["no-cmd.js", "bad2"],
      ["no-handler.js", "bad3"],
    ]) {
      const source = await readFixture(fixture);
      const { fetchImpl } = fakeFetch({ "*": source });
      await expect(
        manager.installPluginFromSource({ url: ALLOWED_URL, name, fetchImpl, stores }),
      ).rejects.toThrow("not a valid command");
      expect(await stores.plugins.get(name)).toBeNull();
      await expect(fs.access(path.join(pluginsDir, `${name}.js`))).rejects.toThrow();
    }
  });

  test("an invalid plugin name is refused", async () => {
    const { manager, stores } = await makeEnv();
    const source = await readFixture("hello.js");
    const { fetchImpl } = fakeFetch({ "*": source });
    await expect(
      manager.installPluginFromSource({ url: ALLOWED_URL, name: "bad name!", fetchImpl, stores }),
    ).rejects.toThrow("valid name");
  });
});

describe("duplicate command refusal", () => {
  test("a plugin whose command already exists is refused and the original keeps working", async () => {
    const { manager, stores, registry } = await makeEnv();
    const originalHandler = async (sock, msg, from, args, msgInfoObj) => {
      await msgInfoObj.sendMessageWTyping(from, { text: "original help" }, { quoted: msg });
    };
    registry.registerCommand("public", {
      cmd: ["help"],
      desc: "Show help",
      usage: "help",
      section: "public",
      handler: originalHandler,
    });

    await expect(installFixture(manager, stores, "dup-help.js", "fakehelp")).rejects.toThrow(
      "Installed but failed to load",
    );

    // The registry kept the original handler, untouched.
    expect(registry.get("public", "help")).toBe(originalHandler);
    expect(registry.get("public", "fakehelp")).toBeUndefined();

    // The refused plugin is recorded as failed, not loaded.
    const entry = await stores.plugins.get("fakehelp");
    expect(entry).not.toBeNull();
    expect(entry.status).toBe("failed");
    expect(entry.failureReason).toMatch('command "help" already exists');

    // The original still answers.
    const sent = await invoke(registry, "public", "help");
    expect(sent[0].message.text).toBe("original help");
  });
});

describe("checksum verification", () => {
  test("a changed file is refused on load with a checksum mismatch", async () => {
    const { manager, stores, registry, pluginsDir } = await makeEnv();
    await installFixture(manager, stores, "hello.js", "hello");
    expect(registry.get("public", "hello")).toBeDefined();

    // Tamper with the installed file, as if it was edited after install.
    await fs.appendFile(path.join(pluginsDir, "hello.js"), "\n// tampered\n", "utf8");

    const fresh = new PluginManager({ stores, registry: new CommandRegistry(), pluginsDir });
    const loaded = await fresh.loadPlugin("hello", stores);
    expect(loaded.ok).toBe(false);
    expect(loaded.error).toMatch("checksum mismatch");
    expect((await stores.plugins.get("hello")).status).toBe("failed");

    const reloaded = await manager.reloadPlugin("hello", stores);
    expect(reloaded.ok).toBe(false);
    expect(reloaded.error).toMatch("checksum mismatch");
  });

  test("an untouched file reloads fine", async () => {
    const { manager, stores, registry } = await makeEnv();
    await installFixture(manager, stores, "hello.js", "hello");
    const result = await manager.reloadPlugin("hello", stores);
    expect(result.ok).toBe(true);
    expect(result.commands).toEqual(["hello", "hi"]);
    const sent = await invoke(registry, "public", "hello");
    expect(sent[0].message.text).toBe("Hello Tester!");
  });
});

describe("remove and reload round-trip", () => {
  test("remove deletes file, manifest and config and unregisters commands; reinstall works", async () => {
    const { manager, stores, registry, pluginsDir } = await makeEnv();
    await installFixture(manager, stores, "hello.js", "hello");
    await manager.setPluginConfig("hello", "greeting", "yo", stores);
    expect(await manager.getPluginConfig("hello", stores)).toEqual({ greeting: "yo" });

    const removed = await manager.removePlugin("hello", stores);
    expect(removed.ok).toBe(true);
    expect(removed.name).toBe("hello");
    await expect(fs.access(path.join(pluginsDir, "hello.js"))).rejects.toThrow();
    expect(await stores.plugins.get("hello")).toBeNull();
    expect(await manager.getPluginConfig("hello", stores)).toEqual({});
    expect(registry.lookup("hello")).toBeUndefined();
    expect(registry.lookup("hi")).toBeUndefined();

    const reload = await manager.reloadPlugin("hello", stores);
    expect(reload.ok).toBe(false);
    expect(reload.error).toMatch('No plugin named "hello" is installed');

    // Reinstalling the same source after removal works.
    await installFixture(manager, stores, "hello.js", "hello");
    expect(registry.get("public", "hello")).toBeDefined();
    const sent = await invoke(registry, "public", "hello");
    expect(sent[0].message.text).toBe("Hello Tester!");
  });

  test("removing a plugin that is not installed fails cleanly", async () => {
    const { manager, stores } = await makeEnv();
    const result = await manager.removePlugin("nope", stores);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch('No plugin named "nope" is installed');
  });

  test("reload picks up new file contents when the checksum is updated", async () => {    const { manager, stores, registry, pluginsDir } = await makeEnv();
    await installFixture(manager, stores, "versioned-v1.js", "versioned");
    let sent = await invoke(registry, "public", "versioned");
    expect(sent[0].message.text).toBe("version one");

    // New version, as a reinstall would record it.
    const v2 = await readFixture("versioned-v2.js");
    await fs.writeFile(path.join(pluginsDir, "versioned.js"), v2, "utf8");
    await stores.plugins.update("versioned", { sha256: sha256(v2), version: "2.0.0" });

    const result = await manager.reloadPlugin("versioned", stores);
    expect(result.ok).toBe(true);
    sent = await invoke(registry, "public", "versioned");
    expect(sent[0].message.text).toBe("version two");
    expect(registry.count("public")).toBe(1); // not double-registered
  });

  test("a plugin with a relative import inside plugins/ still loads and reloads", async () => {
    const { manager, stores, registry, pluginsDir } = await makeEnv();
    // The helper lives in plugins/ already, as a plugin with a relative
    // dependency would have it.
    await fs.writeFile(path.join(pluginsDir, "helper.js"), await readFixture("rel-helper.js"), "utf8");
    await installFixture(manager, stores, "uses-relative.js", "relplug");
    let sent = await invoke(registry, "public", "relplug");
    expect(sent[0].message.text).toBe("got from-helper");

    const reloaded = await manager.reloadPlugin("relplug", stores);
    expect(reloaded.ok).toBe(true);
    sent = await invoke(registry, "public", "relplug");
    expect(sent[0].message.text).toBe("got from-helper");

    // The engine's per-load copy is deleted again, not left behind.
    const files = (await fs.readdir(pluginsDir)).sort();
    expect(files).toEqual(["helper.js", "relplug.js"]);
  });

  test("disable unregisters commands and enable loads them again", async () => {
    const { manager, stores, registry } = await makeEnv();
    await installFixture(manager, stores, "hello.js", "hello");
    await manager.setEnabled("hello", false, stores);
    expect((await stores.plugins.get("hello")).status).toBe("disabled");
    expect(registry.lookup("hello")).toBeUndefined();
    await manager.setEnabled("hello", true, stores);
    expect((await stores.plugins.get("hello")).status).toBe("loaded");
    expect(registry.get("public", "hello")).toBeDefined();
  });

  test("loadAllPlugins keeps going when one plugin is bad", async () => {
    const { manager, stores, pluginsDir } = await makeEnv();
    await installFixture(manager, stores, "hello.js", "hello");
    await installFixture(manager, stores, "versioned-v1.js", "versioned");
    // Break hello's file after install.
    await fs.appendFile(path.join(pluginsDir, "hello.js"), "\n// tampered\n", "utf8");

    const fresh = new PluginManager({
      stores,
      registry: new CommandRegistry(),
      pluginsDir,
    });
    const results = await fresh.loadAllPlugins(stores);
    expect(results).toHaveLength(2);
    const byName = Object.fromEntries(results.map((r) => [r.name, r]));
    expect(byName.hello.ok).toBe(false);
    expect(byName.hello.error).toMatch("checksum mismatch");
    expect(byName.versioned.ok).toBe(true);
    expect(fresh.loaded.has("versioned")).toBe(true);
    expect(fresh.loaded.has("hello")).toBe(false);
  });
});

describe("throwing plugin handlers", () => {
  test("a handler that throws does not crash load or dispatch", async () => {
    const { manager, stores, registry, pluginsDir } = await makeEnv();
    await installFixture(manager, stores, "thrower.js", "thrower");

    // Loading never runs the handler, so it succeeds.
    const fresh = new PluginManager({
      stores,
      registry: new CommandRegistry(),
      pluginsDir,
    });
    const results = await fresh.loadAllPlugins(stores);
    expect(results).toEqual([{ ok: true, name: "thrower", commands: ["thrower"] }]);

    // Invoking the throwing handler replies with a short error, not a throw.
    let sent;
    await expect(
      (async () => {
        sent = await invoke(registry, "public", "thrower");
      })(),
    ).resolves.toBeUndefined();
    expect(sent).toHaveLength(1);
    expect(sent[0].message.text).toMatch("ran into a problem");
  });
});

describe("restricted plugin context", () => {
  test("buildPluginContext exposes only the documented fields", async () => {
    const sent = [];
    const ctx = buildPluginContext({
      sock: { sendMessage: () => { throw new Error("socket must not be used"); } },
      msg: { key: { remoteJid: "123@s.whatsapp.net", participant: "999@s.whatsapp.net" }, pushName: "Tester" },
      from: "123@s.whatsapp.net",
      args: ["a", "b"],
      msgInfoObj: {
        sendMessageWTyping: async (jid, message, options) => {
          sent.push({ jid, message, options });
          return { id: "x" };
        },
        prefix: "-",
        senderJid: "999@s.whatsapp.net",
        updateName: "Tester",
        isGroup: false,
      },
      plugin: { _id: "hello", version: "1.0.0" },
      config: { greeting: "yo" },
    });

    expect(Object.keys(ctx).sort()).toEqual([
      "args",
      "config",
      "from",
      "groupId",
      "isGroup",
      "plugin",
      "prefix",
      "reply",
      "senderJid",
      "senderName",
      "text",
    ]);
    for (const forbidden of ["sock", "socket", "env", "mongo", "client", "db", "process", "credentials", "session"]) {
      expect(ctx).not.toHaveProperty(forbidden);
    }
    expect(ctx.args).toEqual(["a", "b"]);
    expect(ctx.text).toBe("a b");
    expect(ctx.from).toBe("123@s.whatsapp.net");
    expect(ctx.senderJid).toBe("999@s.whatsapp.net");
    expect(ctx.senderName).toBe("Tester");
    expect(ctx.isGroup).toBe(false);
    expect(ctx.groupId).toBeNull();
    expect(ctx.prefix).toBe("-");
    expect(ctx.config).toEqual({ greeting: "yo" });
    expect(ctx.plugin).toEqual({ name: "hello", version: "1.0.0" });

    await ctx.reply("hi");
    expect(sent).toHaveLength(1);
    expect(sent[0].jid).toBe("123@s.whatsapp.net");
    expect(sent[0].message).toEqual({ text: "hi" });
    expect(sent[0].options.quoted).toBeDefined();
  });

  test("a plugin handler only ever sees the restricted ctx, end to end", async () => {
    const { manager, stores, registry } = await makeEnv();
    await installFixture(manager, stores, "spy.js", "spy");
    const sent = await invoke(registry, "public", "spy");
    expect(sent).toHaveLength(1);
    const keys = sent[0].message.text.replace(/^KEYS:/, "").split(",");
    expect(keys).toEqual([
      "args",
      "config",
      "from",
      "groupId",
      "isGroup",
      "plugin",
      "prefix",
      "reply",
      "senderJid",
      "senderName",
      "text",
    ]);
  });
});

describe("stores and config", () => {
  test("memory stores round-trip plugins, sources and config", async () => {
    const { manager, stores } = await makeEnv();
    await installFixture(manager, stores, "hello.js", "hello");

    const listed = await manager.listPlugins(stores);
    expect(listed).toHaveLength(1);
    expect(listed[0]._id).toBe("hello");
    expect(await manager.getPlugin("hello", stores)).toMatchObject({ _id: "hello" });
    expect(await manager.getPlugin("missing", stores)).toBeNull();

    await manager.setPluginConfig("hello", "a", 1, stores);
    await manager.setPluginConfig("hello", "b", "two", stores);
    expect(await manager.getPluginConfig("hello", stores)).toEqual({ a: 1, b: "two" });
    expect(await manager.getPluginConfig("missing", stores)).toEqual({});

    expect(await manager.listSources(stores)).toContain(DEFAULT_SOURCE_PREFIX);
  });
});
