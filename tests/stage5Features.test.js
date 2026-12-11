// Stage 5 features tests (Worker C).
//
// Safety rules for this file:
// - db/client.js is mocked at the module level (the module the code actually
//   reads) with an in-memory fake, exactly like tests/pluginSystem.test.js.
//   The guard test proves the mock is active. Nothing here touches the live
//   MongoDB, the live bot session, or the live plugins/ directory.
// - Network is never used: axios is mocked with fixture responses, global
//   fetch is stubbed per test, and dns/promises is mocked so the SSRF
//   guard in utils/safeFetch.js resolves without a real lookup.
// - Mock factories are self-contained (state on globalThis): Bun hoists
//   mock.module calls above the test file's own top-level statements, so a
//   factory must not close over a test-file binding that is still in TDZ
//   when the factory first runs.
// - The loader counts here are the NEW counts (141 files, 269 keys). The
//   old counts in tests/commandLoader.test.js are intentionally NOT updated
//   here; the coordinator updates them after both Stage 5 workers finish.
import { describe, test, expect, mock, afterEach } from "bun:test";

mock.module("../db/client.js", () => {
  const g = globalThis;
  if (!g.__stage5FakeDbClient) {
    const stores = {};
    const storeFor = (name) => stores[name] || (stores[name] = new Map());
    const match = (doc, filter) => Object.entries(filter || {}).every(([k, v]) => doc?.[k] === v);
    const applyUpdate = (doc, update) => {
      for (const [k, v] of Object.entries(update.$set || {})) {
        const parts = k.split(".");
        let node = doc;
        for (let i = 0; i < parts.length - 1; i++) {
          node[parts[i]] = node[parts[i]] || {};
          node = node[parts[i]];
        }
        node[parts[parts.length - 1]] = v;
      }
      for (const [k, v] of Object.entries(update.$inc || {})) doc[k] = (doc[k] || 0) + v;
    };
    const makeCollection = (name) => {
      const store = storeFor(name);
      return {
        findOne: async (filter) => {
          if (filter?._id !== undefined) return store.get(filter._id) ?? null;
          for (const doc of store.values()) if (match(doc, filter)) return doc;
          return null;
        },
        find: (filter) => {
          // sort() is a stub (same defensive shape as the fakes in
          // tests/sessionBackup.test.js and tests/sessionRestore.test.js):
          // if this mock ever leaks into another test file in the same
          // bun test run, code that chains .find({}).sort(...).toArray()
          // (for example the plugin list in routes/admin.js) still runs
          // instead of throwing on a missing sort method.
          const run = async () => [...store.values()].filter((d) => match(d, filter));
          return { toArray: run, sort: () => ({ toArray: run }) };
        },
        updateOne: async (filter, update, options) => {
          let doc =
            filter?._id !== undefined
              ? store.get(filter._id)
              : [...store.values()].find((d) => match(d, filter));
          if (!doc) {
            if (!options?.upsert) return { matchedCount: 0, modifiedCount: 0 };
            doc = { _id: filter._id };
            store.set(filter._id, doc);
          }
          applyUpdate(doc, update);
          return { matchedCount: 1, modifiedCount: 1 };
        },
        updateMany: async () => ({ matchedCount: 0, modifiedCount: 0 }),
        insertOne: async (doc) => {
          store.set(doc._id, { ...doc });
          return { insertedId: doc._id };
        },
        insertMany: async (docs) => {
          docs.forEach((d) => store.set(d._id, { ...d }));
          return { insertedCount: docs.length };
        },
        deleteOne: async (filter) => ({ deletedCount: store.delete(filter._id) ? 1 : 0 }),
        deleteMany: async () => ({ deletedCount: 0 }),
        replaceOne: async (filter, doc) => {
          store.set(filter._id, doc);
          return { matchedCount: 1 };
        },
        countDocuments: async () => store.size,
        createIndex: async () => ({}),
        distinct: async () => [],
      };
    };
    g.__stage5FakeDbClient = {
      __mockDbClient: true,
      db: () => ({
        collection: makeCollection,
        listCollections: () => ({ toArray: async () => [] }),
        createCollection: async () => ({}),
      }),
      __stores: stores,
    };
  }
  return { default: g.__stage5FakeDbClient };
});

mock.module("axios", () => {
  const g = globalThis;
  if (!g.__stage5FakeAxios) {
    const state = { getImpl: null, postImpl: null, calls: [] };
    const fake = {
      get: (...a) => {
        state.calls.push(["get", a[0]]);
        if (state.getImpl) return state.getImpl(...a);
        throw new Error(`axios.get not stubbed for ${a[0]}`);
      },
      post: (...a) => {
        state.calls.push(["post", a[0]]);
        if (state.postImpl) return state.postImpl(...a);
        throw new Error(`axios.post not stubbed for ${a[0]}`);
      },
      defaults: {},
      create: () => fake,
    };
    fake.default = fake;
    g.__stage5FakeAxios = fake;
    g.__stage5FakeAxiosState = state;
  }
  return g.__stage5FakeAxios;
});

mock.module("dns/promises", () => {
  const g = globalThis;
  if (!g.__stage5FakeDns) {
    const fake = {
      lookup: async () => [{ address: "93.184.216.34", family: 4 }],
    };
    fake.default = fake;
    g.__stage5FakeDns = fake;
  }
  return g.__stage5FakeDns;
});

import { Readable } from "node:stream";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { t, mergeTranslationManifest, clearLangCache } from "../utils/i18n.js";
import manifest from "../lang/stage5-features.translations.json";
import {
  AI_PROVIDERS,
  normalizeAiProvider,
  setAiProvider,
  getGlobalAiProvider,
  getGroupAiProvider,
  resolveAiProvider,
} from "../utils/aiProvider.js";
import { askLLM } from "../utils/chat.js";
import { parseFacebookUrl, parseTikTokUrl, parsePinterestUrl } from "../utils/ytdlp.js";
import { downloadSocialVideo, __setDownloaderForTests } from "../utils/socialDownload.js";
import {
  isScreenshotUrlSyntaxOk,
  buildScreenshotUrl,
} from "../commands/group/members/screenshot.js";
import screenshotCmd from "../commands/group/members/screenshot.js";
import {
  fetchRepoInfo,
  parseRepoArg,
  buildZipUrl,
  __clearGithubCacheForTests,
} from "../commands/group/members/github.js";
import githubCmd from "../commands/group/members/github.js";
import { searchMovie, parseImdbSuggest } from "../commands/group/members/imdb.js";
import imdbCmd from "../commands/group/members/imdb.js";
import { fetchBibleVerse } from "../commands/group/members/bible.js";
import bibleCmd from "../commands/group/members/bible.js";
import { fetchQuranVerse, parseQuranReference } from "../commands/group/members/quran.js";
import quranCmd from "../commands/group/members/quran.js";
import {
  uploadToCatbox,
  guessCatboxExt,
  MAX_CATBOX_BYTES,
} from "../commands/group/members/catbox.js";
import catboxCmd from "../commands/group/members/catbox.js";
import { fetchProfilePicture } from "../commands/group/members/getpp.js";
import getppCmd from "../commands/group/members/getpp.js";
import { downloadQuotedImage } from "../commands/owner/setpp.js";
import setppCmd from "../commands/owner/setpp.js";
import { fetchWallpaperLinks } from "../commands/group/members/wallpaper.js";
import wallpaperCmd from "../commands/group/members/wallpaper.js";
import { buildImagineUrl } from "../commands/group/members/imagine.js";
import imagineCmd from "../commands/group/members/imagine.js";
import fbCmd from "../commands/group/members/fb.js";
import tiktokCmd from "../commands/group/members/tiktok.js";
import pinterestCmd from "../commands/group/members/pinterest.js";
import aiprovCmd from "../commands/public/aiprov.js";
import hangmanCmd from "../commands/group/members/hangman.js";
import eightballCmd, { EIGHTBALL_ANSWERS } from "../commands/group/members/eightball.js";
import dareCmd, { DARES } from "../commands/group/members/dare.js";
import truthCmd, { TRUTHS } from "../commands/group/members/truth.js";
import shipCmd, { shipScore, shipLineFor, parseShipArgs } from "../commands/group/members/ship.js";
import insultCmd, { INSULTS } from "../commands/group/members/insult.js";
import complimentCmd, { COMPLIMENTS } from "../commands/group/members/compliment.js";
import fontCmd, { toFancy, FONT_STYLES } from "../commands/group/members/font.js";
import {
  WORDS,
  MAX_WRONG,
  HANGMAN_STAGES,
  newGame,
  guessLetter,
  renderHangman,
  blanksFor,
  startGame,
  stopGame,
  isActive,
  handleHangmanGuess,
  __gamesForTests,
} from "../features/hangman.js";
import {
  commandsPublic,
  commandsMembers,
  commandsAdmins,
  commandsOwners,
  cmdToText,
  commandsReadyPromise,
} from "../utils/commandLoader.js";
import { commandRegistry, CommandRegistry } from "../utils/commandRegistry.js";

const axiosState = () => globalThis.__stage5FakeAxiosState;
const fakeStores = () => globalThis.__stage5FakeDbClient.__stores;
const fakeClient = () => globalThis.__stage5FakeDbClient;
const groupStore = () => fakeStores().Groups || new Map();
const settingsStore = () => fakeStores().Settings || new Map();
// Production always creates the Groups doc before any command runs, so a
// group write is an updateOne without upsert. Seed the doc the same way.
const seedGroup = async (id) =>
  fakeClient().db("MyBotDataDB").collection("Groups").insertOne({ _id: id });

// Invoke a command handler the way the dispatcher does. Returns the list
// of messages the handler tried to send.
const invoke = async (
  handler,
  {
    args = [],
    evv = "",
    isGroup = true,
    isOwner = false,
    isStrictOwner = false,
    isGroupAdmin = false,
    senderJid = "111@s.whatsapp.net",
    from = "120363999999@g.us",
    extendedMessageOriginal = null,
    sock = {},
    lang = "en",
  } = {},
) => {
  const sent = [];
  const msgInfoObj = {
    sendMessageWTyping: async (jid, message, options) => {
      sent.push({ jid, message, options });
      return { id: "fake-msg-id" };
    },
    prefix: "-",
    senderJid,
    updateName: "Tester",
    updateId: "111",
    isGroup,
    isOwner,
    isStrictOwner,
    isGroupAdmin,
    isBotAdmin: true,
    groupAdmins: [],
    groupMetadata: { subject: "Test Group" },
    botNumber: ["15519003377@s.whatsapp.net"],
    command: "test",
    evv,
    lang,
    type: "conversation",
    content: "",
    extendedMessageOriginal,
    cache: null,
    startTime: Date.now(),
  };
  const msg = {
    key: { remoteJid: from, participant: isGroup ? senderJid : undefined, id: "msg-1" },
    pushName: "Tester",
    message: { conversation: evv },
  };
  await handler(sock, msg, from, args, msgInfoObj);
  return sent;
};

const textOf = (sent, i = 0) => sent[i]?.message?.text ?? "";

// Minimal valid MP4 bytes (ftyp box) so isValidVideoFile accepts the file.
const fakeMp4 = () =>
  Buffer.from([
    0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0, 1, 2, 3, 4,
  ]);

const imageStreamResponse = (buf = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4])) => ({
  status: 200,
  headers: { "content-type": "image/jpeg", "content-length": String(buf.length) },
  data: Readable.from([buf]),
});

afterEach(() => {
  axiosState().getImpl = null;
  axiosState().postImpl = null;
  axiosState().calls.length = 0;
  __setDownloaderForTests(null);
  __clearGithubCacheForTests();
  clearLangCache();
});

describe("guard: mocks and fakes are actually active", () => {
  test("db/client.js resolves to the mock, never the live client", async () => {
    const mod = await import("../db/client.js");
    expect(mod.default?.__mockDbClient).toBe(true);
  });

  test("axios resolves to the fake, never the network", async () => {
    const axios = (await import("axios")).default;
    axiosState().getImpl = async () => ({ status: 200, data: {} });
    await expect(axios.get("https://example.com/x")).resolves.toMatchObject({ status: 200 });
    expect(axiosState().calls).toEqual([["get", "https://example.com/x"]]);
  });
});

describe("i18n manifest: stage5.features keys", () => {
  test("manifest has all six languages and every framework key in each", () => {
    expect(Object.keys(manifest).sort()).toEqual(["en", "es", "fr", "ha", "hi", "pt"]);
    const framework = Object.keys(manifest.en).filter(
      (k) => !/eightball\d+|dare\d+|truth\d+|shipLine\d+|insult\d+|compliment\d+/.test(k),
    );
    expect(framework.length).toBe(70);
    for (const lang of ["ha", "fr", "es", "pt", "hi"]) {
      for (const key of framework) {
        expect(typeof manifest[lang][key], `${lang} missing ${key}`).toBe("string");
      }
    }
    for (const key of Object.keys(manifest.en)) {
      expect(key.startsWith("stage5.features.")).toBe(true);
    }
  });

  test("placeholders match across languages", () => {
    const ph = (s) =>
      [...s.matchAll(/\{(\w+)\}/g)]
        .map((m) => m[1])
        .sort()
        .join(",");
    for (const lang of ["ha", "fr", "es", "pt", "hi"]) {
      for (const key of Object.keys(manifest[lang])) {
        expect(ph(manifest[lang][key])).toBe(ph(manifest.en[key]));
      }
    }
  });

  test("t() returns the manifest strings, with fallback to English", () => {
    expect(t("stage5.features.shipUsage", "fr")).toBe(
      "Donnez-moi deux prénoms. Exemple : -ship John Mary",
    );
    expect(t("stage5.features.shipUsage", "ha")).toContain("sunaye biyu");
    // Bank lines are English-only in the manifest; other languages fall back.
    expect(t("stage5.features.dare1", "fr")).toBe(
      "Send a voice note singing your favourite song chorus.",
    );
    expect(t("stage5.features.eightball1", "hi")).toBe("It is certain.");
    // Unknown key falls back to the fallback argument, never throws.
    expect(t("stage5.features.noSuchKey", "en", {}, "fallback text")).toBe("fallback text");
    expect(t("stage5.features.noSuchKey", "xx")).toBe("stage5.features.noSuchKey");
    // Interpolation works through the manifest.
    expect(
      t("stage5.features.shipResult", "en", { name1: "A", name2: "B", score: "42", line: "ok" }),
    ).toBe("A + B = 42%\nok");
  });

  test("mergeTranslationManifest still works for a new manifest", () => {
    const merged = mergeTranslationManifest({
      en: { "stage5.features.testMerge": "merged" },
      fr: { "stage5.features.testMerge": "fusionné" },
    });
    expect(merged).toBe(2);
    expect(t("stage5.features.testMerge", "fr")).toBe("fusionné");
    expect(t("stage5.features.testMerge", "es")).toBe("merged");
  });
});

describe("loader counts: new commands load with 0 duplicates", () => {
  // Worker B is adding commands in parallel (group gaps), so absolute
  // totals move while this suite runs. This test asserts the properties
  // that must hold regardless: zero duplicates anywhere, every Worker C
  // command registered in its bucket, and the registry matching the
  // loader. The coordinator sets the final absolute counts in
  // tests/commandLoader.test.js after both workers finish.
  const MY_KEYS = {
    public: ["aiprov"],
    members: [
      "imagine",
      "fb",
      "tiktok",
      "pinterest",
      "screenshot",
      "github",
      "hangman",
      "8ball",
      "8b",
      "dare",
      "truth",
      "ship",
      "shipit",
      "insult",
      "compliment",
      "font",
      "fancy",
      "imdb",
      "bible",
      "quran",
      "getpp",
      "wallpaper",
      "catbox",
    ],
    admins: [],
    owner: ["setpp"],
  };
  const MY_FILES = {
    public: ["aiprov.js"],
    members: [
      "imagine.js",
      "fb.js",
      "tiktok.js",
      "pinterest.js",
      "screenshot.js",
      "github.js",
      "hangman.js",
      "eightball.js",
      "dare.js",
      "truth.js",
      "ship.js",
      "insult.js",
      "compliment.js",
      "font.js",
      "imdb.js",
      "bible.js",
      "quran.js",
      "getpp.js",
      "wallpaper.js",
      "catbox.js",
    ],
    admins: [],
    owner: ["setpp.js"],
  };

  test("no duplicates anywhere; every Worker C command registered", async () => {
    await commandsReadyPromise;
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
    const countJsFiles = (dir) =>
      fs.readdirSync(path.join(repoRoot, dir)).filter((f) => f.endsWith(".js")).length;
    // Baseline (119 files, 244 keys) + my 22 files and 25 keys, at least:
    // Worker B may have added more on top while this suite runs.
    const totalFiles = Object.values(bucketDirs).reduce((n, dir) => n + countJsFiles(dir), 0);
    expect(totalFiles).toBeGreaterThanOrEqual(141);
    const loaderTotal =
      Object.keys(commandsPublic).length +
      Object.keys(commandsMembers).length +
      Object.keys(commandsAdmins).length +
      Object.keys(commandsOwners).length;
    expect(loaderTotal).toBeGreaterThanOrEqual(269);

    // Every Worker C file exists on disk and its keys are registered.
    for (const [bucket, files] of Object.entries(MY_FILES)) {
      for (const file of files) {
        expect(
          fs.existsSync(path.join(repoRoot, bucketDirs[bucket], file)),
          `${bucket}/${file} should exist`,
        ).toBe(true);
      }
    }
    for (const [bucket, keys] of Object.entries(MY_KEYS)) {
      for (const key of keys) {
        expect(typeof bucketMaps[bucket][key], `${bucket}/${key} should be registered`).toBe(
          "function",
        );
        expect(commandRegistry.lookup(key)?.bucket).toBe(bucket);
      }
    }

    // Independent tally: read every command file's own export.
    const seen = new Map();
    const duplicates = [];
    let files = 0;
    for (const [bucket, dir] of Object.entries(bucketDirs)) {
      for (const file of fs
        .readdirSync(path.join(repoRoot, dir))
        .filter((n) => n.endsWith(".js"))) {
        files += 1;
        const mod = await import(pathToFileURL(path.join(repoRoot, dir, file)).href);
        const info = mod.default();
        expect(Array.isArray(info.cmd)).toBe(true);
        expect(typeof info.handler).toBe("function");
        expect(typeof info.desc).toBe("string");
        expect(typeof info.usage).toBe("string");
        // section is optional in a command file (the loader defaults it
        // from the folder); when present it must be a string.
        expect(info.section === undefined || typeof info.section === "string").toBe(true);
        for (const key of info.cmd) {
          if (seen.has(key))
            duplicates.push({ key, first: seen.get(key), second: `${bucket}/${file}` });
          else seen.set(key, `${bucket}/${file}`);
        }
      }
    }
    expect(files).toBe(totalFiles);
    expect(duplicates).toEqual([]);
    expect(seen.size).toBe(loaderTotal);
    expect(commandRegistry.count()).toBe(loaderTotal);
  }, 15000);

  test("new commands appear in the help menu, in the right buckets", async () => {
    const menus = await cmdToText();
    const findDetail = (list, key) => list.find((entry) => entry.cmd.includes(key));
    expect(findDetail(menus.publicCommands, "aiprov")?.section).toBe("ai");
    expect(findDetail(menus.ownerCommands, "setpp")?.section).toBe("owner");
    for (const key of ["fb", "tiktok", "pinterest"]) {
      expect(findDetail(menus.groupCommands, key)?.section).toBe("media");
    }
    for (const key of [
      "hangman",
      "8ball",
      "dare",
      "truth",
      "ship",
      "insult",
      "compliment",
      "font",
    ]) {
      expect(findDetail(menus.groupCommands, key)?.section).toBe("games");
    }
    expect(findDetail(menus.groupCommands, "imagine")?.section).toBe("ai");
    for (const key of ["screenshot", "github", "imdb", "bible", "quran", "getpp", "catbox"]) {
      expect(findDetail(menus.groupCommands, key)?.section).toBe("tools");
    }
    expect(findDetail(menus.groupCommands, "wallpaper")?.section).toBe("media");
    expect(commandRegistry.lookup("aiprov").bucket).toBe("public");
    expect(commandRegistry.lookup("8b").bucket).toBe("members");
    expect(commandRegistry.lookup("shipit").bucket).toBe("members");
    expect(commandRegistry.lookup("fancy").bucket).toBe("members");
    expect(commandRegistry.lookup("setpp").bucket).toBe("owner");
  });
});

describe("aiProvider: storage and resolution", () => {
  test("normalizeAiProvider accepts only auto/gemini/groq, case-insensitive", () => {
    expect(normalizeAiProvider("gemini")).toBe("gemini");
    expect(normalizeAiProvider("GROQ")).toBe("groq");
    expect(normalizeAiProvider("Auto")).toBe("auto");
    expect(normalizeAiProvider("gpt")).toBe("auto");
    expect(normalizeAiProvider("")).toBe("auto");
    expect(normalizeAiProvider(null)).toBe("auto");
    expect(AI_PROVIDERS).toEqual(["auto", "gemini", "groq"]);
  });

  test("set/get group provider round-trips through the fake Groups doc", async () => {
    await seedGroup("120363999999@g.us");
    expect(await getGroupAiProvider("120363999999@g.us")).toBe("auto");
    await setAiProvider("group", "120363999999@g.us", "gemini");
    expect(await getGroupAiProvider("120363999999@g.us")).toBe("gemini");
    expect(groupStore().get("120363999999@g.us").aiProvider).toBe("gemini");
    await expect(setAiProvider("group", "120363999999@g.us", "gpt")).rejects.toThrow(
      "Unsupported AI provider",
    );
    await expect(setAiProvider("wrong-scope", "x", "gemini")).rejects.toThrow(
      "Invalid AI provider scope",
    );
  });

  test("set/get global provider round-trips through Settings", async () => {
    expect(await getGlobalAiProvider()).toBe("auto");
    await setAiProvider("global", null, "groq");
    expect(await getGlobalAiProvider()).toBe("groq");
    expect(settingsStore().get("aiProvider").provider).toBe("groq");
  });

  test("resolveAiProvider prefers the group doc, else the group setting, else global", async () => {
    expect(await resolveAiProvider({ isGroup: true, groupDoc: { aiProvider: "groq" } })).toBe(
      "groq",
    );
    expect(await resolveAiProvider({ isGroup: true, groupDoc: {} })).toBe("auto");
    await seedGroup("120363999999@g.us");
    await setAiProvider("group", "120363999999@g.us", "gemini");
    expect(await resolveAiProvider({ isGroup: true, groupJid: "120363999999@g.us" })).toBe(
      "gemini",
    );
    await setAiProvider("global", null, "groq");
    expect(await resolveAiProvider({ isGroup: false })).toBe("groq");
    expect(
      await resolveAiProvider({
        isGroup: true,
        groupJid: "120363999999@g.us",
        groupDoc: { aiProvider: "groq" },
      }),
    ).toBe("groq");
  });
});

describe("aiprov command", () => {
  const aiprov = aiprovCmd().handler;
  const groupId = "120363999999@g.us";

  test("group admin sets the group provider and it is stored", async () => {
    await seedGroup(groupId);
    const sent = await invoke(aiprov, { args: ["gemini"], isGroupAdmin: true, from: groupId });
    expect(textOf(sent)).toBe("AI provider for this group is now gemini.");
    expect(groupStore().get(groupId).aiProvider).toBe("gemini");
  });

  test("plain -aiprov reports the current provider", async () => {
    await seedGroup(groupId);
    await setAiProvider("group", groupId, "groq");
    const sent = await invoke(aiprov, { args: [], isGroupAdmin: true, from: groupId });
    expect(textOf(sent)).toContain("AI provider here: groq.");
  });

  test("unknown provider is refused and nothing is stored", async () => {
    await seedGroup(groupId);
    const sent = await invoke(aiprov, { args: ["gpt"], isGroupAdmin: true, from: groupId });
    expect(textOf(sent)).toContain('Unknown provider "gpt"');
    expect(groupStore().get(groupId)?.aiProvider).toBeUndefined();
  });

  test("a non-admin cannot set the group provider", async () => {
    await seedGroup(groupId);
    const sent = await invoke(aiprov, {
      args: ["gemini"],
      isGroupAdmin: false,
      isOwner: false,
      from: groupId,
    });
    expect(textOf(sent)).toMatch(/permission|admin/i);
    expect(groupStore().get(groupId)?.aiProvider).toBeUndefined();
  });

  test("in DM the owner sets the global default; anyone else is refused", async () => {
    const sent = await invoke(aiprov, {
      args: ["groq"],
      isGroup: false,
      isOwner: true,
      from: "111@s.whatsapp.net",
    });
    expect(textOf(sent)).toBe(
      "Default AI provider is now groq. Groups with their own setting are not affected.",
    );
    expect(settingsStore().get("aiProvider").provider).toBe("groq");
    const denied = await invoke(aiprov, {
      args: ["groq"],
      isGroup: false,
      isOwner: false,
      from: "222@s.whatsapp.net",
    });
    expect(textOf(denied)).toMatch(/owner/i);
  });
});

describe("askLLM provider selection", () => {
  const llmFetchStub = (behaviour = {}) => {
    const calls = [];
    const stub = async (url) => {
      calls.push(String(url));
      if (String(url).includes("generativelanguage.googleapis.com")) {
        if (behaviour.gemini === "fail") return { ok: false, status: 500, json: async () => ({}) };
        return {
          ok: true,
          status: 200,
          json: async () => ({ choices: [{ message: { content: "gemini reply" } }] }),
        };
      }
      if (String(url).includes("api.groq.com")) {
        if (behaviour.groq === "fail") return { ok: false, status: 500, json: async () => ({}) };
        return {
          ok: true,
          status: 200,
          json: async () => ({ choices: [{ message: { content: "groq reply" } }] }),
        };
      }
      if (String(url).includes("pollinations")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ choices: [{ message: { content: "pollinations reply" } }] }),
        };
      }
      throw new Error(`unexpected fetch: ${url}`);
    };
    return { stub, calls };
  };

  const withLlmEnv = async (fn) => {
    const saved = {};
    for (const k of ["USE_LOCAL_LLM", "GEMINI_API_KEY", "GOOGLE_API_KEY", "GROQ_API_KEY"])
      saved[k] = process.env[k];
    const origFetch = globalThis.fetch;
    try {
      process.env.USE_LOCAL_LLM = "false";
      process.env.GEMINI_API_KEY = "fake-gemini-key";
      process.env.GROQ_API_KEY = "fake-groq-key";
      delete process.env.GOOGLE_API_KEY;
      return await fn();
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      globalThis.fetch = origFetch;
    }
  };

  const msgs = [{ role: "user", content: "hello" }];

  test("auto tries Gemini first, Groq only when Gemini fails", async () => {
    await withLlmEnv(async () => {
      const { stub, calls } = llmFetchStub();
      globalThis.fetch = stub;
      expect(await askLLM(msgs, { provider: "auto" })).toBe("gemini reply");
      expect(calls).toHaveLength(1);
      expect(calls[0]).toContain("generativelanguage.googleapis.com");

      const failing = llmFetchStub({ gemini: "fail" });
      globalThis.fetch = failing.stub;
      expect(await askLLM(msgs, { provider: "auto" })).toBe("groq reply");
      expect(failing.calls[0]).toContain("generativelanguage.googleapis.com");
      expect(failing.calls[1]).toContain("api.groq.com");
    });
  });

  test("gemini provider tries Gemini only, then Pollinations, never Groq", async () => {
    await withLlmEnv(async () => {
      const { stub, calls } = llmFetchStub();
      globalThis.fetch = stub;
      expect(await askLLM(msgs, { provider: "gemini" })).toBe("gemini reply");
      expect(calls).toHaveLength(1);

      const failing = llmFetchStub({ gemini: "fail" });
      globalThis.fetch = failing.stub;
      expect(await askLLM(msgs, { provider: "gemini" })).toBe("pollinations reply");
      expect(failing.calls.some((u) => u.includes("groq"))).toBe(false);
      expect(failing.calls.some((u) => u.includes("pollinations"))).toBe(true);
    });
  });

  test("groq provider tries Groq only, then Pollinations, never Gemini", async () => {
    await withLlmEnv(async () => {
      const { stub, calls } = llmFetchStub();
      globalThis.fetch = stub;
      expect(await askLLM(msgs, { provider: "groq" })).toBe("groq reply");
      expect(calls).toHaveLength(1);
      expect(calls[0]).toContain("api.groq.com");

      const failing = llmFetchStub({ groq: "fail" });
      globalThis.fetch = failing.stub;
      expect(await askLLM(msgs, { provider: "groq" })).toBe("pollinations reply");
      expect(failing.calls.some((u) => u.includes("generativelanguage"))).toBe(false);
    });
  });

  test("no keys at all falls back to Pollinations", async () => {
    await withLlmEnv(async () => {
      delete process.env.GEMINI_API_KEY;
      delete process.env.GROQ_API_KEY;
      const { stub, calls } = llmFetchStub();
      globalThis.fetch = stub;
      expect(await askLLM(msgs, {})).toBe("pollinations reply");
      expect(calls).toHaveLength(1);
      expect(calls[0]).toContain("pollinations");
    });
  });

  test("an unknown provider value behaves like auto", async () => {
    await withLlmEnv(async () => {
      const { stub, calls } = llmFetchStub();
      globalThis.fetch = stub;
      expect(await askLLM(msgs, { provider: "gpt" })).toBe("gemini reply");
      expect(calls[0]).toContain("generativelanguage.googleapis.com");
    });
  });
});

describe("yt-dlp host allowlist: facebook / tiktok / pinterest", () => {
  test("allowlisted hosts pass", () => {
    expect(parseFacebookUrl("https://www.facebook.com/watch/?v=123")).toContain("facebook.com");
    expect(parseFacebookUrl("https://fb.watch/abc123/")).toContain("fb.watch");
    expect(parseFacebookUrl("https://m.facebook.com/watch/?v=123")).toContain("m.facebook.com");
    expect(parseTikTokUrl("https://www.tiktok.com/@user/video/123")).toContain("tiktok.com");
    expect(parseTikTokUrl("https://vm.tiktok.com/abc/")).toContain("vm.tiktok.com");
    expect(parseTikTokUrl("https://vt.tiktok.com/abc/")).toContain("vt.tiktok.com");
    expect(parsePinterestUrl("https://www.pinterest.com/pin/123/")).toContain("pinterest.com");
    expect(parsePinterestUrl("https://pin.it/abc123")).toContain("pin.it");
  });

  test("arbitrary and internal URLs are refused", () => {
    for (const bad of [
      "https://facebook.com.evil.com/watch",
      "https://tiktok.com@evil.com/video/1",
      "https://pin.it.evil.com/abc",
      "http://169.254.169.254/",
      "http://localhost:8080/",
      "http://127.0.0.1/admin",
      "https://instagram.com/reel/abc",
      "ftp://www.tiktok.com/video/1",
      "javascript:alert(1)",
      "",
      "www.facebook.com/watch",
    ]) {
      expect(parseFacebookUrl(bad), bad).toBeNull();
      expect(parseTikTokUrl(bad), bad).toBeNull();
      expect(parsePinterestUrl(bad), bad).toBeNull();
    }
  });
});

describe("social download flow (fake yt-dlp)", () => {
  const runDownload = async (downloader, platform = "Facebook") => {
    __setDownloaderForTests(downloader);
    const sent = [];
    const msgInfoObj = {
      sendMessageWTyping: async (jid, message, options) => {
        sent.push({ jid, message, options });
        return { id: "x" };
      },
      lang: "en",
    };
    const msg = { key: { remoteJid: "120363999999@g.us" } };
    const ok = await downloadSocialVideo({
      url: "https://www.facebook.com/watch/?v=1",
      platform,
      msg,
      from: "120363999999@g.us",
      msgInfoObj,
    });
    return { ok, sent };
  };

  const fakeDownloader = (info, { writeFile = true, throwOnDownload = null } = {}) => {
    const calls = [];
    const fn = async (url, opts) => {
      calls.push(opts?.dumpSingleJson ? "info" : "download");
      if (opts?.dumpSingleJson) return info;
      if (throwOnDownload) throw new Error(throwOnDownload);
      if (writeFile) fs.writeFileSync(opts.output, fakeMp4());
      return {};
    };
    fn.calls = calls;
    return fn;
  };

  const goodInfo = { title: "Test Video", duration: 60, ext: "mp4", formats: [{ vcodec: "avc1" }] };

  test("downloads and sends the video with a caption", async () => {
    const dl = fakeDownloader(goodInfo);
    const { ok, sent } = await runDownload(dl);
    expect(ok).toBe(true);
    expect(dl.calls).toEqual(["info", "download"]);
    expect(sent).toHaveLength(2);
    expect(textOf(sent, 0)).toContain("Downloading your video");
    expect(Buffer.isBuffer(sent[1].message.video)).toBe(true);
    expect(sent[1].message.caption).toContain("Test Video");
    expect(sent[1].message.caption).toContain("Size:");
  });

  test("a post with no video is refused plainly, no download attempted", async () => {
    const dl = fakeDownloader({
      title: "Pic",
      duration: 0,
      ext: "jpg",
      formats: [{ vcodec: "none" }],
    });
    const { ok, sent } = await runDownload(dl, "Pinterest");
    expect(ok).toBe(false);
    expect(dl.calls).toEqual(["info"]);
    expect(textOf(sent, 1)).toContain("has no video to download");
  });

  test("a video over 30 minutes is refused", async () => {
    const dl = fakeDownloader({ ...goodInfo, duration: 3600 });
    const { ok, sent } = await runDownload(dl);
    expect(ok).toBe(false);
    expect(textOf(sent, 1)).toContain("60 minutes");
  });

  test("a downloader failure replies honestly instead of throwing", async () => {
    const dl = fakeDownloader(goodInfo, { throwOnDownload: "boom" });
    let ok;
    let sent;
    await expect(
      (async () => {
        ({ ok, sent } = await runDownload(dl));
      })(),
    ).resolves.toBeUndefined();
    expect(ok).toBe(false);
    expect(textOf(sent, 1)).toContain("Download failed");
  });

  test("fb / tiktok / pinterest handlers validate, then download", async () => {
    const noUrl = await invoke(fbCmd().handler, { args: [] });
    expect(textOf(noUrl)).toContain("Example: -fb <link>");
    const badUrl = await invoke(tiktokCmd().handler, { args: ["https://youtube.com/watch?v=1"] });
    expect(textOf(badUrl)).toContain("does not look like a TikTok link");
    const badPin = await invoke(pinterestCmd().handler, { args: ["https://example.com/x"] });
    expect(textOf(badPin)).toContain("does not look like a Pinterest link");

    const dl = fakeDownloader(goodInfo);
    __setDownloaderForTests(dl);
    const sent = await invoke(fbCmd().handler, { args: ["https://fb.watch/abc/"] });
    expect(sent).toHaveLength(2);
    expect(Buffer.isBuffer(sent[1].message.video)).toBe(true);
  });
});

describe("screenshot URL validation", () => {
  test("isScreenshotUrlSyntaxOk refuses localhost, private and link-local hosts", () => {
    expect(isScreenshotUrlSyntaxOk("https://example.com/page?q=1")).toBe(true);
    expect(isScreenshotUrlSyntaxOk("http://example.com:80/x")).toBe(true);
    for (const bad of [
      "http://localhost:8080/admin",
      "http://localhost/x",
      "https://foo.localhost/x",
      "http://127.0.0.1/",
      "http://10.0.0.5/",
      "http://172.16.0.9/",
      "http://192.168.1.1/",
      "http://169.254.169.254/latest/meta-data",
      "http://[::1]/",
      "http://[fe80::1]/",
      "ftp://example.com/x",
      "javascript:alert(1)",
      "https://user:pass@example.com/",
      "https://example.com:8443/",
      "not a url",
      "",
    ]) {
      expect(isScreenshotUrlSyntaxOk(bad), bad).toBe(false);
    }
  });

  test("buildScreenshotUrl points at thum.io fullpage", () => {
    expect(buildScreenshotUrl("https://example.com")).toBe(
      "https://image.thum.io/get/fullpage/https://example.com",
    );
  });

  test("handler refuses bad URLs and fetches good ones", async () => {
    const usage = await invoke(screenshotCmd().handler, { args: [] });
    expect(textOf(usage)).toContain("Example: -screenshot https://example.com");
    const bad = await invoke(screenshotCmd().handler, { args: ["http://127.0.0.1/admin"] });
    expect(textOf(bad)).toContain("not allowed");

    axiosState().getImpl = async (url) => {
      expect(url).toContain("image.thum.io");
      return {
        status: 200,
        headers: { "content-type": "image/png" },
        data: Buffer.from([137, 80, 78, 71]),
      };
    };
    const sent = await invoke(screenshotCmd().handler, { args: ["https://example.com"] });
    expect(sent).toHaveLength(2);
    expect(textOf(sent, 0)).toContain("Taking a screenshot");
    expect(Buffer.isBuffer(sent[1].message.image)).toBe(true);
    expect(sent[1].message.caption).toBe("https://example.com");
  });
});

describe("github repo info", () => {
  test("parseRepoArg accepts owner/repo only", () => {
    expect(parseRepoArg("octocat/hello-world")).toEqual({ owner: "octocat", repo: "hello-world" });
    expect(parseRepoArg("a/b/c")).toBeNull();
    expect(parseRepoArg("justone")).toBeNull();
    expect(parseRepoArg("")).toBeNull();
    expect(parseRepoArg("owner/repo with space")).toBeNull();
  });

  test("buildZipUrl uses the default branch", () => {
    expect(buildZipUrl("octocat", "hello-world", "main")).toBe(
      "https://codeload.github.com/octocat/hello-world/zip/refs/heads/main",
    );
  });

  test("fetchRepoInfo parses the card and caches for 10 minutes", async () => {
    let calls = 0;
    const fakeGet = async (url) => {
      calls += 1;
      expect(url).toBe("https://api.github.com/repos/octocat/hello-world");
      return {
        status: 200,
        data: {
          full_name: "octocat/hello-world",
          description: "My first repo",
          stargazers_count: 42,
          language: "JavaScript",
          default_branch: "main",
          html_url: "https://github.com/octocat/hello-world",
        },
      };
    };
    const info = await fetchRepoInfo("octocat", "hello-world", fakeGet);
    expect(info).toMatchObject({
      fullName: "octocat/hello-world",
      stars: 42,
      language: "JavaScript",
    });
    expect(info.zipUrl).toBe("https://codeload.github.com/octocat/hello-world/zip/refs/heads/main");
    await fetchRepoInfo("octocat", "hello-world", fakeGet);
    expect(calls).toBe(1); // second call served from cache
  });

  test("handler replies with the card, and 404 is honest", async () => {
    const usage = await invoke(githubCmd().handler, { args: [] });
    expect(textOf(usage)).toContain("-github owner/repo");
    const bad = await invoke(githubCmd().handler, { args: ["not-a-repo"] });
    expect(textOf(bad)).toContain("-github owner/repo");

    axiosState().getImpl = async () => ({
      status: 200,
      data: {
        full_name: "octocat/hello-world",
        description: "My first repo",
        stargazers_count: 42,
        language: "JavaScript",
        default_branch: "main",
        html_url: "https://github.com/octocat/hello-world",
      },
    });
    const sent = await invoke(githubCmd().handler, { args: ["octocat/hello-world"] });
    expect(textOf(sent)).toContain("octocat/hello-world");
    expect(textOf(sent)).toContain("Stars: 42");
    expect(textOf(sent)).toContain("codeload.github.com/octocat/hello-world/zip/refs/heads/main");

    axiosState().getImpl = async () => ({ status: 404, data: { message: "Not Found" } });
    const missing = await invoke(githubCmd().handler, { args: ["nope/nothing"] });
    expect(textOf(missing)).toContain("Could not find repo nope/nothing");
  });
});

describe("imdb / bible / quran lookups (fixture responses)", () => {
  test("parseImdbSuggest takes the first titled match", () => {
    expect(parseImdbSuggest({ d: [] })).toBeNull();
    expect(parseImdbSuggest({})).toBeNull();
    expect(
      parseImdbSuggest({
        d: [
          { l: "Inception", y: 2010, s: "Leonardo DiCaprio, Joseph Gordon-Levitt", q: "feature" },
          { l: "Inception 2", y: 2020 },
        ],
      }),
    ).toEqual({
      title: "Inception",
      year: "2010",
      stars: "Leonardo DiCaprio, Joseph Gordon-Levitt",
      plot: "feature",
    });
  });

  test("searchMovie hits the suggestion endpoint for the first letter", async () => {
    const fakeGet = async (url) => {
      expect(url).toBe("https://v2.sg.media-imdb.com/suggestion/titles/i/Inception.json");
      return { status: 200, data: { d: [{ l: "Inception", y: 2010, s: "Leonardo DiCaprio" }] } };
    };
    expect(await searchMovie("Inception", fakeGet)).toMatchObject({
      title: "Inception",
      year: "2010",
    });
  });

  test("imdb handler: usage, not-found, card", async () => {
    expect(textOf(await invoke(imdbCmd().handler, { args: [], evv: "" }))).toContain(
      "Example: -imdb Inception",
    );
    axiosState().getImpl = async () => ({ status: 200, data: { d: [] } });
    expect(textOf(await invoke(imdbCmd().handler, { args: ["Zzzzz"], evv: "Zzzzz" }))).toContain(
      'Could not find a movie called "Zzzzz"',
    );
    axiosState().getImpl = async () => ({
      status: 200,
      data: { d: [{ l: "Inception", y: 2010, s: "Leonardo DiCaprio", q: "feature" }] },
    });
    const sent = await invoke(imdbCmd().handler, { args: ["Inception"], evv: "Inception" });
    expect(textOf(sent)).toContain("Inception (2010)");
    expect(textOf(sent)).toContain("Leonardo DiCaprio");
  });

  test("fetchBibleVerse parses the verse and reports 404", async () => {
    const ok = await fetchBibleVerse("john 3:16", async (url) => {
      expect(url).toBe("https://bible-api.com/john%203%3A16");
      return {
        status: 200,
        data: {
          reference: "John 3:16",
          text: "For God so loved the world...",
          translation_name: "King James Version",
        },
      };
    });
    expect(ok).toMatchObject({ reference: "John 3:16", translation: "King James Version" });
    await expect(
      fetchBibleVerse("nope 9:99", async () => ({ status: 404, data: {} })),
    ).rejects.toMatchObject({ status: 404 });
    expect(textOf(await invoke(bibleCmd().handler, { args: [], evv: "" }))).toContain(
      "Example: -bible john 3:16",
    );
  });

  test("parseQuranReference accepts chapter:verse only", () => {
    expect(parseQuranReference("2:255")).toEqual({ surah: 2, ayah: 255 });
    expect(parseQuranReference("114:6")).toEqual({ surah: 114, ayah: 6 });
    expect(parseQuranReference("john 3:16")).toBeNull();
    expect(parseQuranReference("2")).toBeNull();
    expect(parseQuranReference("")).toBeNull();
  });

  test("fetchQuranVerse parses the ayah with its surah name", async () => {
    const verse = await fetchQuranVerse("2:255", async (url) => {
      expect(url).toBe("https://api.alquran.cloud/v1/ayah/2%3A255/en.asad");
      return {
        status: 200,
        data: {
          data: {
            text: "Allah! There is no god but He...",
            numberInSurah: 255,
            surah: { number: 2, englishName: "Al-Baqara" },
          },
        },
      };
    });
    expect(verse).toMatchObject({ reference: "2:255", surahName: "Al-Baqara" });
    expect(textOf(await invoke(quranCmd().handler, { args: ["nope"], evv: "nope" }))).toContain(
      "Example: -quran 2:255",
    );
  });
});

describe("catbox upload", () => {
  test("uploadToCatbox posts the file and returns the link", async () => {
    const fakePost = async (url, form, opts) => {
      expect(url).toBe("https://catbox.moe/user/api.php");
      expect(opts.headers["content-type"]).toContain("multipart/form-data");
      return { status: 200, data: "https://files.catbox.moe/abc123.jpg\n" };
    };
    const link = await uploadToCatbox(Buffer.from([1, 2, 3]), "photo.jpg", fakePost);
    expect(link).toBe("https://files.catbox.moe/abc123.jpg");
    await expect(
      uploadToCatbox(Buffer.from([1]), "x.jpg", async () => ({ status: 500, data: "error" })),
    ).rejects.toThrow("catbox HTTP 500");
  });

  test("guessCatboxExt uses the mime type, then the file name", () => {
    expect(guessCatboxExt("image", { mimetype: "image/png" })).toBe("png");
    expect(guessCatboxExt("video", { mimetype: "video/mp4" })).toBe("mp4");
    expect(guessCatboxExt("document", { mimetype: "application/pdf", fileName: "doc.pdf" })).toBe(
      "pdf",
    );
    expect(guessCatboxExt("document", { mimetype: "application/octet-stream" })).toBe("bin");
  });

  test("50 MB cap is defined and the handler refuses non-media replies", async () => {
    expect(MAX_CATBOX_BYTES).toBe(50 * 1024 * 1024);
    const sent = await invoke(catboxCmd().handler, { args: [], extendedMessageOriginal: null });
    expect(textOf(sent)).toContain("Reply to an image, video or document");
    const noMedia = await invoke(catboxCmd().handler, {
      args: [],
      extendedMessageOriginal: { quotedMessage: { conversation: "hello" } },
    });
    expect(textOf(noMedia)).toContain("Reply to an image, video or document");
  });
});

describe("getpp / setpp profile pictures", () => {
  test("fetchProfilePicture returns null without a URL, buffer with one", async () => {
    const noUrlSock = { profilePictureUrl: async () => undefined };
    expect(
      await fetchProfilePicture(noUrlSock, "111@s.whatsapp.net", async () => Buffer.from([9])),
    ).toBeNull();
    const sock = {
      profilePictureUrl: async (jid, type) => {
        expect(jid).toBe("111@s.whatsapp.net");
        expect(type).toBe("image");
        return "https://example.com/pp.jpg";
      },
    };
    const buf = await fetchProfilePicture(sock, "111@s.whatsapp.net", async (url) => {
      expect(url).toBe("https://example.com/pp.jpg");
      return Buffer.from([1, 2, 3]);
    });
    expect(buf).toEqual(Buffer.from([1, 2, 3]));
  });

  test("getpp handler: usage, no-picture, and success", async () => {
    const usage = await invoke(getppCmd().handler, {
      args: [],
      isGroup: true,
      extendedMessageOriginal: null,
    });
    expect(textOf(usage)).toContain("Tag or reply to someone");

    const sock404 = {
      profilePictureUrl: async () => {
        throw new Error("404 not found");
      },
    };
    const none = await invoke(getppCmd().handler, {
      args: [],
      sock: sock404,
      extendedMessageOriginal: { participant: "999@s.whatsapp.net" },
    });
    expect(textOf(none)).toBe("999 has no profile picture.");

    const sockOk = { profilePictureUrl: async () => "https://example.com/pp.jpg" };
    axiosState().getImpl = async () => imageStreamResponse();
    const sent = await invoke(getppCmd().handler, {
      args: [],
      sock: sockOk,
      extendedMessageOriginal: { participant: "999@s.whatsapp.net" },
    });
    expect(Buffer.isBuffer(sent[0].message.image)).toBe(true);
    expect(sent[0].message.caption).toBe("@999");
    expect(sent[0].message.mentions).toEqual(["999@s.whatsapp.net"]);
  });

  test("downloadQuotedImage returns null without an image, buffer with one", async () => {
    expect(
      await downloadQuotedImage({ key: {} }, { conversation: "hi" }, async () => Buffer.from([1])),
    ).toBeNull();
    const buf = await downloadQuotedImage(
      { key: { remoteJid: "1@g.us" } },
      { imageMessage: { mimetype: "image/jpeg" } },
      async (mediaMsg) => {
        expect(mediaMsg.message.imageMessage).toBeDefined();
        return Buffer.from([5, 6, 7]);
      },
    );
    expect(buf).toEqual(Buffer.from([5, 6, 7]));
  });

  test("setpp handler: non-owner refused, no image refused", async () => {
    const denied = await invoke(setppCmd().handler, {
      args: [],
      isOwner: false,
      extendedMessageOriginal: { quotedMessage: { imageMessage: {} } },
    });
    expect(textOf(denied)).toMatch(/owner/i);
    const noImage = await invoke(setppCmd().handler, {
      args: [],
      isOwner: true,
      extendedMessageOriginal: { quotedMessage: { conversation: "hi" } },
    });
    expect(textOf(noImage)).toContain("Reply to an image with -setpp");
    const noQuote = await invoke(setppCmd().handler, {
      args: [],
      isOwner: true,
      extendedMessageOriginal: null,
    });
    expect(textOf(noQuote)).toContain("Reply to an image with -setpp");
  });
});

describe("wallpaper and imagine (fixture images)", () => {
  test("fetchWallpaperLinks parses Bing murl results", async () => {
    const html =
      "x murl&quot;:&quot;https://a.example.com/1.jpg&quot; y murl&quot;:&quot;https://b.example.com/2.jpg?x=1&amp;y=2&quot;";
    const links = await fetchWallpaperLinks("mountains", async (url) => {
      expect(url).toContain("bing.com/images/search");
      expect(url).toContain("mountains%20wallpaper");
      return { data: html };
    });
    expect(links).toEqual(["https://a.example.com/1.jpg", "https://b.example.com/2.jpg?x=1&y=2"]);
  });

  test("wallpaper handler: usage, not-found, and one image back", async () => {
    expect(textOf(await invoke(wallpaperCmd().handler, { args: [], evv: "" }))).toContain(
      "Example: -wallpaper mountains",
    );
    axiosState().getImpl = async () => ({ data: "no results here" });
    expect(textOf(await invoke(wallpaperCmd().handler, { args: ["zzz"], evv: "zzz" }))).toContain(
      'No wallpaper found for "zzz"',
    );
    axiosState().getImpl = async (url) => {
      if (String(url).includes("bing.com")) {
        return { data: "murl&quot;:&quot;https://img.example.com/w.jpg&quot;" };
      }
      return imageStreamResponse();
    };
    const sent = await invoke(wallpaperCmd().handler, { args: ["mountains"], evv: "mountains" });
    expect(Buffer.isBuffer(sent[0].message.image)).toBe(true);
    expect(sent[0].message.caption).toBe("mountains");
  });

  test("buildImagineUrl encodes the prompt with 1024px and nologo", () => {
    expect(buildImagineUrl("a cat & a dog")).toBe(
      "https://image.pollinations.ai/prompt/a%20cat%20%26%20a%20dog?width=1024&height=1024&nologo=true",
    );
  });

  test("imagine handler: usage, too-long, and an image back", async () => {
    expect(textOf(await invoke(imagineCmd().handler, { args: [], evv: "" }))).toContain(
      "Example: -imagine a cat riding a bicycle at sunset",
    );
    const long = "x".repeat(201);
    expect(textOf(await invoke(imagineCmd().handler, { args: [long], evv: long }))).toContain(
      "Keep the prompt under 200 characters",
    );
    axiosState().getImpl = async (url) => {
      expect(url).toContain("image.pollinations.ai/prompt/a%20cat");
      return imageStreamResponse();
    };
    const sent = await invoke(imagineCmd().handler, { args: ["a", "cat"], evv: "a cat" });
    expect(sent).toHaveLength(2);
    expect(textOf(sent, 0)).toContain("Drawing that for you");
    expect(Buffer.isBuffer(sent[1].message.image)).toBe(true);
    expect(sent[1].message.caption).toBe("a cat");
  });
});

describe("games: banks, ship, font", () => {
  test("bank sizes are as specified, keys unique, no empty lines", () => {
    expect(EIGHTBALL_ANSWERS).toHaveLength(20);
    expect(DARES).toHaveLength(30);
    expect(TRUTHS).toHaveLength(30);
    expect(INSULTS).toHaveLength(20);
    expect(COMPLIMENTS).toHaveLength(20);
    for (const bank of [EIGHTBALL_ANSWERS, DARES, TRUTHS, INSULTS, COMPLIMENTS]) {
      const keys = bank.map((b) => b.key);
      expect(new Set(keys).size).toBe(keys.length);
      for (const entry of bank) {
        expect(entry.text.length).toBeGreaterThan(3);
        expect(entry.key.startsWith("stage5.features.")).toBe(true);
      }
    }
    // Insults stay light: no slurs or targeted harassment in the bank.
    const banned = /\b(nigger|faggot|bitch|whore|slut|cunt|retard|kill yourself)\b/i;
    for (const entry of INSULTS) expect(entry.text).not.toMatch(banned);
  });

  test("8ball needs a question and answers from the bank", async () => {
    expect(textOf(await invoke(eightballCmd().handler, { args: [], evv: "" }))).toContain(
      "Example: -8ball will it rain tomorrow?",
    );
    const sent = await invoke(eightballCmd().handler, {
      args: ["will", "it", "rain?"],
      evv: "will it rain?",
    });
    expect(EIGHTBALL_ANSWERS.map((a) => a.text)).toContain(textOf(sent));
  });

  test("dare and truth reply with a prefixed bank line", async () => {
    const dare = await invoke(dareCmd().handler, { args: [] });
    expect(textOf(dare)).toMatch(/^Dare: /);
    expect(DARES.map((d) => `Dare: ${d.text}`)).toContain(textOf(dare));
    const truth = await invoke(truthCmd().handler, { args: [] });
    expect(textOf(truth)).toMatch(/^Truth: /);
    expect(TRUTHS.map((d) => `Truth: ${d.text}`)).toContain(textOf(truth));
  });

  test("insult and compliment reply with a bank line", async () => {
    const insult = await invoke(insultCmd().handler, { args: [] });
    expect(INSULTS.map((i) => i.text)).toContain(textOf(insult));
    const compliment = await invoke(complimentCmd().handler, { args: [] });
    expect(COMPLIMENTS.map((c) => c.text)).toContain(textOf(compliment));
  });

  test("ship is deterministic: same pair, same score, either order", () => {
    const a = shipScore("John", "Mary");
    expect(shipScore("John", "Mary")).toBe(a);
    expect(shipScore("Mary", "John")).toBe(a);
    expect(shipScore("john", "mary")).toBe(a);
    expect(a).toBeGreaterThanOrEqual(0);
    expect(a).toBeLessThanOrEqual(100);
    expect(shipScore("A", "B")).not.toBe(shipScore("C", "D"));
    expect(shipLineFor(5).max).toBe(10);
    expect(shipLineFor(99).max).toBe(100);
    expect(parseShipArgs(["John", "vs", "Mary"])).toEqual(["John", "Mary"]);
    expect(parseShipArgs(["John", "Mary"])).toEqual(["John", "Mary"]);
    expect(parseShipArgs(["John"])).toBeNull();
  });

  test("ship handler formats the score and a fun line", async () => {
    expect(textOf(await invoke(shipCmd().handler, { args: ["John"] }))).toContain(
      "Example: -ship John Mary",
    );
    const sent = await invoke(shipCmd().handler, { args: ["John", "Mary"] });
    const score = shipScore("John", "Mary");
    expect(textOf(sent)).toContain(`John + Mary = ${score}%`);
  });

  test("font mapping: bold, italic, mono, script, with passthrough", () => {
    expect(toFancy("bold", "Abc 123!")).toBe("𝐀𝐛𝐜 𝟏𝟐𝟑!");
    expect(toFancy("italic", "Abc")).toBe("𝐴𝑏𝑐");
    expect(toFancy("mono", "Abc 123")).toBe("𝙰𝚋𝚌 𝟷𝟸𝟹");
    expect(toFancy("script", "Be")).toBe("ℬℯ");
    expect(toFancy("script", "Hello")).toBe("ℋℯ𝓁𝓁ℴ");
    expect(toFancy("bold", "")).toBe("");
    expect(toFancy("unknown", "hi")).toBeNull();
    expect(FONT_STYLES).toEqual(["bold", "italic", "mono", "script"]);
  });

  test("font handler: usage, bad style, no text, styled reply", async () => {
    expect(textOf(await invoke(fontCmd().handler, { args: [] }))).toContain(
      "Usage: -font <bold|italic|mono|script> <text>",
    );
    expect(textOf(await invoke(fontCmd().handler, { args: ["weird", "hi"] }))).toContain(
      'Unknown style "weird"',
    );
    expect(textOf(await invoke(fontCmd().handler, { args: ["bold"] }))).toContain(
      "Add some text after the style",
    );
    const sent = await invoke(fontCmd().handler, { args: ["bold", "hi"] });
    expect(textOf(sent)).toBe("𝐡𝐢");
  });
});

describe("hangman", () => {
  test("word list has 200 unique common words, 3 to 8 letters", () => {
    expect(WORDS).toHaveLength(200);
    expect(new Set(WORDS).size).toBe(200);
    for (const w of WORDS) {
      expect(w).toMatch(/^[a-z]{3,8}$/);
    }
  });

  test("guessLetter drives a game to a win, a repeat, and a loss", () => {
    const game = newGame("apple");
    expect(guessLetter(game, "a").status).toBe("good");
    expect(guessLetter(game, "A").status).toBe("repeat");
    expect(guessLetter(game, "z").status).toBe("bad");
    expect(game.wrong).toBe(1);
    expect(guessLetter(game, "1").status).toBe("invalid");
    expect(guessLetter(game, "p").status).toBe("good");
    expect(guessLetter(game, "l").status).toBe("good");
    expect(guessLetter(game, "e").status).toBe("win");
    expect(blanksFor(game)).toBe("a p p l e");

    const loser = newGame("cat");
    const wrongs = ["b", "d", "e", "f", "g", "h"];
    for (let i = 0; i < wrongs.length - 1; i++) {
      expect(guessLetter(loser, wrongs[i]).status).toBe("bad");
    }
    expect(guessLetter(loser, wrongs[5]).status).toBe("lose");
    expect(loser.wrong).toBe(MAX_WRONG);
    expect(renderHangman(loser)).toContain("/ \\");
    expect(HANGMAN_STAGES).toHaveLength(MAX_WRONG + 1);
  });

  test("start/stop/isActive manage one game per chat", async () => {
    const chatId = "120363111111@g.us";
    const sent = [];
    const sock = {
      sendMessage: async (jid, m) => {
        sent.push(m.text);
        return {};
      },
    };
    expect(isActive(chatId)).toBe(false);
    await startGame(sock, chatId, "en");
    expect(isActive(chatId)).toBe(true);
    expect(sent[0]).toContain("Hangman started!");
    await startGame(sock, chatId, "en");
    expect(sent[1]).toContain("already running");
    await stopGame(sock, chatId, "en");
    expect(isActive(chatId)).toBe(false);
    expect(sent[2]).toContain("Hangman stopped");
    await stopGame(sock, chatId, "en");
    expect(sent[3]).toContain("No hangman game is running");
  });

  test("handleHangmanGuess consumes letters and ignores everything else", async () => {
    const chatId = "120363222222@g.us";
    const sent = [];
    const sock = {
      sendMessage: async (jid, m) => {
        sent.push(m.text);
        return {};
      },
    };
    await startGame(sock, chatId, "en");
    const word = __gamesForTests.get(chatId).word;
    const goodLetter = word[0];

    const guess = (text, participant = "111@s.whatsapp.net") => ({
      key: { remoteJid: chatId, participant, id: `m-${text}-${Math.random()}` },
      message: { conversation: text },
    });
    // A word, a command and a message in another chat are all ignored.
    expect(await handleHangmanGuess(sock, guess("hello"))).toBe(false);
    expect(await handleHangmanGuess(sock, guess("-help"))).toBe(false);
    expect(
      await handleHangmanGuess(sock, {
        key: { remoteJid: "120363333333@g.us", participant: "111@s.whatsapp.net", id: "m-x" },
        message: { conversation: goodLetter },
      }),
    ).toBe(false);
    // A correct letter is consumed and answered.
    expect(await handleHangmanGuess(sock, guess(goodLetter))).toBe(true);
    expect(sent.at(-1)).toContain("Good guess!");
    // The same letter again is a repeat, not a new guess.
    expect(await handleHangmanGuess(sock, guess(goodLetter))).toBe(true);
    expect(sent.at(-1)).toContain("already guessed");
    // Six wrong letters end the game with the word revealed.
    const wrongs = "abcdefghijklmnopqrstuvwxyz".split("").filter((c) => !word.includes(c));
    for (const letter of wrongs.slice(0, MAX_WRONG)) {
      await handleHangmanGuess(sock, guess(letter));
    }
    expect(isActive(chatId)).toBe(false);
    expect(sent.at(-1)).toContain(`The word was ${word}`);
    await stopGame(sock, chatId, "en");
  });

  test("hangman command starts and stops a game", async () => {
    const chatId = "120363444444@g.us";
    // startGame/stopGame send through sock.sendMessage (like ticTacToe),
    // not through sendMessageWTyping, so record those calls here.
    // Games are owner-only to start (2026-12-11), so invoke as the owner.
    const sockSent = [];
    const sock = {
      sendMessage: async (jid, m) => {
        sockSent.push(m.text);
        return {};
      },
    };
    await invoke(hangmanCmd().handler, { args: [], from: chatId, sock, isStrictOwner: true });
    expect(sockSent[0]).toContain("Hangman started!");
    const again = await invoke(hangmanCmd().handler, { args: [], from: chatId, sock });
    expect(textOf(again)).toContain("already running");
    await invoke(hangmanCmd().handler, { args: ["stop"], from: chatId, sock });
    expect(sockSent.at(-1)).toContain("Hangman stopped");
  });
});

describe("a throwing new feature does not crash the loader or dispatch", () => {
  test("a throwing handler surfaces to the caller and other commands keep working", async () => {
    const registry = new CommandRegistry();
    const throwing = async () => {
      throw new Error("kaboom");
    };
    const good = async (sock, msg, from, args, msgInfoObj) => {
      await msgInfoObj.sendMessageWTyping(from, { text: "still here" }, { quoted: msg });
    };
    registry.registerCommand("members", {
      cmd: ["boom"],
      desc: "throws",
      usage: "boom",
      section: "games",
      handler: throwing,
    });
    registry.registerCommand("members", {
      cmd: ["fine"],
      desc: "works",
      usage: "fine",
      section: "games",
      handler: good,
    });
    expect(registry.get("members", "boom")).toBe(throwing);
    expect(registry.get("members", "fine")).toBe(good);

    // The throw is catchable by the dispatcher (core/events.js catches per
    // message); it never takes the registry or the process down.
    const msg = { key: { remoteJid: "1@g.us" } };
    const msgInfoObj = { sendMessageWTyping: async () => ({}) };
    await expect(
      registry.get("members", "boom")({}, msg, "1@g.us", [], msgInfoObj),
    ).rejects.toThrow("kaboom");
    const sent = await invoke(registry.get("members", "fine"), {});
    expect(textOf(sent)).toBe("still here");
    expect(registry.count("members")).toBe(2);
  });

  test("every new command factory returns valid info (a factory that threw would break the loader)", async () => {
    const factories = [
      aiprovCmd,
      fbCmd,
      tiktokCmd,
      pinterestCmd,
      screenshotCmd,
      githubCmd,
      hangmanCmd,
      eightballCmd,
      dareCmd,
      truthCmd,
      shipCmd,
      insultCmd,
      complimentCmd,
      fontCmd,
      imdbCmd,
      bibleCmd,
      quranCmd,
      getppCmd,
      wallpaperCmd,
      catboxCmd,
      imagineCmd,
      setppCmd,
    ];
    expect(factories).toHaveLength(22);
    for (const factory of factories) {
      const info = factory();
      expect(Array.isArray(info.cmd) && info.cmd.length > 0).toBe(true);
      expect(typeof info.handler).toBe("function");
      expect(typeof info.desc).toBe("string");
      expect(typeof info.usage).toBe("string");
      expect(typeof info.section).toBe("string");
    }
  });
});
