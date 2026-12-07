// Language system tests (Stage 5). See LANGUAGE-SYSTEM.md for the design.
//
// Safety rules for this file:
// - db/client.js is mocked at the module level (the module the db helpers
//   actually read from) with an in-memory fake: Groups and Members are
//   plain Maps, and findOne/updateOne behave like MongoDB without upsert
//   (updateOne on a missing document matches nothing). The guard test
//   below proves the mock is active: if the real module were loaded
//   instead, the guard would see a real MongoClient, not the mock
//   sentinel. Never mock the "mongodb" package here — that does not
//   intercept the bare specifier and caused a live-session wipe in
//   Stage 3. Follow the exact pattern in tests/pluginSystem.test.js.
// - Nothing here touches the live MongoDB, the live bot, or the network.
//   Language files are read from disk (lang/*.json); no manifest files
//   are written.
import { describe, test, expect, mock, beforeEach } from "bun:test";

mock.module("../db/client.js", () => {
  const makeCollection = () => {
    const docs = new Map();
    return {
      __docs: docs,
      findOne: async (query) => {
        const doc = docs.get(query?._id);
        return doc ? { ...doc } : null;
      },
      updateOne: async (filter, update) => {
        const doc = docs.get(filter?._id);
        if (!doc) return { matchedCount: 0, modifiedCount: 0 };
        if (update?.$set) Object.assign(doc, update.$set);
        return { matchedCount: 1, modifiedCount: 1 };
      },
      insertOne: async (doc) => {
        docs.set(doc._id, { ...doc });
        return { insertedId: doc._id };
      },
    };
  };
  const collections = { Groups: makeCollection(), Members: makeCollection() };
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
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  SUPPORTED_LANGS,
  DEFAULT_LANG,
  LANG_CACHE_TTL_MS,
  t,
  getLang,
  setLang,
  clearLangCache,
  mergeTranslationManifest,
} from "../utils/i18n.js";
import languageCmd from "../commands/public/language.js";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const langDir = path.join(repoRoot, "lang");

const getFakeDb = async () => (await import("../db/client.js")).default;

const seed = async (collection, id, doc) => {
  const fake = await getFakeDb();
  fake.__collections[collection].__docs.set(id, { _id: id, ...doc });
};

const readDoc = async (collection, id) => {
  const fake = await getFakeDb();
  return fake.__collections[collection].__docs.get(id);
};

beforeEach(async () => {
  clearLangCache();
  (await getFakeDb()).__reset();
});

// Invoke -language the way the dispatcher does: the handler receives
// (sock, msg, from, args, msgInfoObj). Returns the messages it sent.
const invokeLanguage = async ({
  args = [],
  isGroup = false,
  isGroupAdmin = false,
  isOwner = false,
  senderJid = "123@s.whatsapp.net",
  from = "123@s.whatsapp.net",
  lang = "en",
} = {}) => {
  const info = languageCmd();
  const sent = [];
  const msgInfoObj = {
    sendMessageWTyping: async (jid, message, options) => {
      sent.push({ jid, message, options });
      return { id: "fake-msg-id" };
    },
    prefix: "-",
    senderJid,
    isGroup,
    isGroupAdmin,
    isOwner,
    lang,
  };
  const msg = { key: { remoteJid: from }, pushName: "Tester" };
  await info.handler({}, msg, from, args, msgInfoObj);
  return sent;
};

const flattenKeys = (obj, prefix = "") => {
  const keys = [];
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object") keys.push(...flattenKeys(v, full));
    else keys.push(full);
  }
  return keys.sort();
};

describe("guard: mocks are actually active", () => {
  test("db/client.js resolves to the mock, never the live client", async () => {
    const mod = await import("../db/client.js");
    expect(mod.default?.__mockDbClient).toBe(true);
  });

  test("the fake database is empty at the start of each test", async () => {
    const fake = await getFakeDb();
    expect(fake.__collections.Groups.__docs.size).toBe(0);
    expect(fake.__collections.Members.__docs.size).toBe(0);
  });
});

describe("SUPPORTED_LANGS", () => {
  test("six languages with the specified codes and native names", () => {
    expect(Object.keys(SUPPORTED_LANGS).sort()).toEqual(["en", "es", "fr", "ha", "hi", "pt"]);
    expect(SUPPORTED_LANGS).toEqual({
      en: "English",
      ha: "Hausa",
      fr: "Français",
      es: "Español",
      pt: "Português",
      hi: "हिन्दी",
    });
    expect(DEFAULT_LANG).toBe("en");
    expect(LANG_CACHE_TTL_MS).toBe(5 * 60 * 1000);
  });

  test("all six language files exist, parse, and carry the same key set", () => {
    const byLang = {};
    for (const code of Object.keys(SUPPORTED_LANGS)) {
      const parsed = JSON.parse(fs.readFileSync(path.join(langDir, `${code}.json`), "utf8"));
      byLang[code] = flattenKeys(parsed);
      expect(byLang[code].length).toBeGreaterThan(0);
    }
    for (const code of ["ha", "fr", "es", "pt", "hi"]) {
      expect(byLang[code]).toEqual(byLang.en);
    }
  });
});

describe("t() lookup", () => {
  test("returns the string in each language", () => {
    expect(t("common.done", "en")).toBe("Done.");
    expect(t("common.done", "ha")).toBe("An gama.");
    expect(t("common.done", "fr")).toBe("Terminé.");
    expect(t("common.done", "es")).toBe("Listo.");
    expect(t("common.done", "pt")).toBe("Pronto.");
    expect(t("common.done", "hi")).toBe("हो गया।");
    expect(t("menu.hello", "ha", { name: "Smar" })).toBe("Sannu, Smar!");
    expect(t("language.title", "fr")).toBe("Langue du bot");
  });

  test("falls back to English when a key is missing in a language", () => {
    const merged = mergeTranslationManifest({
      en: { "stage5.test.onlyEnglish": "Only English" },
    });
    expect(merged).toBe(1);
    expect(t("stage5.test.onlyEnglish", "fr")).toBe("Only English");
    expect(t("stage5.test.onlyEnglish", "ha")).toBe("Only English");
  });

  test("falls back to the key when missing everywhere, or to fallback", () => {
    expect(t("no.such.key", "en")).toBe("no.such.key");
    expect(t("no.such.key", "fr")).toBe("no.such.key");
    expect(t("no.such.key", "en", {}, "fallback text")).toBe("fallback text");
  });

  test("variable interpolation replaces {name} placeholders", () => {
    expect(t("menu.hello", "en", { name: "Smar" })).toBe("Hello, Smar!");
    expect(t("common.didYouMean", "en", { command: "-help" })).toBe("Did you mean *-help*?");
    expect(t("common.botOff", "en", { prefix: "-" })).toBe(
      "By default, bot is turned off in this group.\nAsk the Owner to activate.\n\nUse -dev",
    );
    // A placeholder with no matching var stays visible, never eaten.
    expect(t("menu.hello", "en", {})).toBe("Hello, {name}!");
    expect(t("menu.hello", "en")).toBe("Hello, {name}!");
  });

  test("an unknown language code falls back to English", () => {
    expect(t("common.done", "xx")).toBe("Done.");
    expect(t("common.done", "")).toBe("Done.");
    expect(t("common.done", null)).toBe("Done.");
  });

  test("a throwing lookup never crashes: bad keys, bad vars, non-string values", () => {
    expect(() => t(null)).not.toThrow();
    expect(() => t(undefined)).not.toThrow();
    expect(() => t(123)).not.toThrow();
    expect(() => t("common.done", "en", null)).not.toThrow();
    expect(() => t("common.done", "en", "not-an-object")).not.toThrow();
    expect(t("common.done", "en", null)).toBe("Done.");
    // "menu.sections" is an object, not a string: not a usable translation.
    expect(t("menu.sections", "en")).toBe("menu.sections");
    expect(t("", "en")).toBe("");
    expect(t("common.done", "en", {}, "fb")).toBe("Done.");
  });
});

describe("getLang / setLang", () => {
  test("defaults to English when nothing is stored", async () => {
    expect(await getLang("123@g.us", "456@s.whatsapp.net")).toBe("en");
    expect(await getLang("123@s.whatsapp.net", "123@s.whatsapp.net")).toBe("en");
  });

  test("per-user setting applies in a DM", async () => {
    await seed("Members", "123@s.whatsapp.net", { lang: "es" });
    expect(await getLang("123@s.whatsapp.net", "123@s.whatsapp.net")).toBe("es");
  });

  test("per-group setting beats per-user setting", async () => {
    await seed("Groups", "123@g.us", { lang: "fr" });
    await seed("Members", "456@s.whatsapp.net", { lang: "es" });
    expect(await getLang("123@g.us", "456@s.whatsapp.net")).toBe("fr");
  });

  test("a group without a language falls through to the user's language", async () => {
    await seed("Groups", "123@g.us", { isBotOn: true });
    await seed("Members", "456@s.whatsapp.net", { lang: "hi" });
    expect(await getLang("123@g.us", "456@s.whatsapp.net")).toBe("hi");
  });

  test("a stored code that is not supported is ignored", async () => {
    await seed("Members", "123@s.whatsapp.net", { lang: "xx" });
    expect(await getLang("123@s.whatsapp.net", "123@s.whatsapp.net")).toBe("en");
    await seed("Groups", "123@g.us", { lang: "klingon" });
    await seed("Members", "456@s.whatsapp.net", { lang: "pt" });
    expect(await getLang("123@g.us", "456@s.whatsapp.net")).toBe("pt");
  });

  test("setLang rejects an invalid code and an invalid scope", async () => {
    await expect(setLang("group", "123@g.us", "xx")).rejects.toThrow("Unsupported");
    await expect(setLang("user", "123@s.whatsapp.net", "")).rejects.toThrow("Unsupported");
    await expect(setLang("user", "123@s.whatsapp.net", "EN")).rejects.toThrow("Unsupported");
    await expect(setLang("chat", "123@g.us", "fr")).rejects.toThrow("Invalid language scope");
    await expect(setLang("group", "", "fr")).rejects.toThrow("id is required");
  });

  test("setLang writes the field and getLang reads it back", async () => {
    await seed("Groups", "123@g.us", { isBotOn: true });
    expect(await setLang("group", "123@g.us", "pt")).toBe(true);
    expect((await readDoc("Groups", "123@g.us")).lang).toBe("pt");
    expect(await getLang("123@g.us", "456@s.whatsapp.net")).toBe("pt");

    await seed("Members", "123@s.whatsapp.net", { username: "Tester" });
    expect(await setLang("user", "123@s.whatsapp.net", "ha")).toBe(true);
    expect((await readDoc("Members", "123@s.whatsapp.net")).lang).toBe("ha");
    expect((await readDoc("Members", "123@s.whatsapp.net")).username).toBe("Tester");
    expect(await getLang("123@s.whatsapp.net", "123@s.whatsapp.net")).toBe("ha");
  });

  test("getLang caches for 5 minutes and setLang invalidates the cache", async () => {
    await seed("Groups", "123@g.us", { lang: "fr" });
    expect(await getLang("123@g.us", "456@s.whatsapp.net")).toBe("fr");
    // Change the stored value behind the cache: the cached answer stays.
    (await readDoc("Groups", "123@g.us")).lang = "es";
    expect(await getLang("123@g.us", "456@s.whatsapp.net")).toBe("fr");
    clearLangCache();
    expect(await getLang("123@g.us", "456@s.whatsapp.net")).toBe("es");

    // setLang must invalidate, so the next read sees the new value.
    await setLang("group", "123@g.us", "hi");
    expect(await getLang("123@g.us", "456@s.whatsapp.net")).toBe("hi");
  });

  test("getLang is fail-open on a database error", async () => {
    const fake = await getFakeDb();
    const original = fake.__collections.Groups.findOne;
    fake.__collections.Groups.findOne = async () => {
      throw new Error("database is down");
    };
    try {
      expect(await getLang("123@g.us", "456@s.whatsapp.net")).toBe("en");
    } finally {
      fake.__collections.Groups.findOne = original;
    }
    const originalMember = fake.__collections.Members.findOne;
    fake.__collections.Members.findOne = async () => {
      throw new Error("database is down");
    };
    try {
      expect(await getLang("123@s.whatsapp.net", "123@s.whatsapp.net")).toBe("en");
    } finally {
      fake.__collections.Members.findOne = originalMember;
    }
  });
});

describe("mergeTranslationManifest", () => {
  test("merges flat stage5 keys per language, with English fallback", () => {
    const merged = mergeTranslationManifest({
      en: { "stage5.test.merged": "Merged English" },
      fr: { "stage5.test.merged": "Fusionné" },
    });
    expect(merged).toBe(2);
    expect(t("stage5.test.merged", "fr")).toBe("Fusionné");
    expect(t("stage5.test.merged", "es")).toBe("Merged English");
    expect(t("stage5.test.merged", "en")).toBe("Merged English");
  });

  test("ignores bad input instead of throwing", () => {
    expect(mergeTranslationManifest(null)).toBe(0);
    expect(mergeTranslationManifest(undefined)).toBe(0);
    expect(mergeTranslationManifest("nope")).toBe(0);
    expect(mergeTranslationManifest({ xx: { "stage5.test.bad": "x" } })).toBe(0);
    expect(mergeTranslationManifest({ en: { "stage5.test.bad": 5 } })).toBe(0);
    expect(mergeTranslationManifest({ en: { "": "empty key" } })).toBe(0);
    expect(t("stage5.test.bad", "en")).toBe("stage5.test.bad");
  });
});

describe("-language command", () => {
  test("no args in a DM lists the languages and the current language", async () => {
    const sent = await invokeLanguage({ args: [] });
    expect(sent).toHaveLength(1);
    const text = sent[0].message.text;
    for (const [code, name] of Object.entries(SUPPORTED_LANGS)) {
      expect(text).toContain(`*${code}* — ${name}`);
    }
    expect(text).toContain("Current language: English");
    expect(text).toContain("This sets your own language.");
    expect(text).toContain("Use -language <code> to change it.");
  });

  test("no args in a group shows the group scope line", async () => {
    const sent = await invokeLanguage({
      args: [],
      isGroup: true,
      from: "123@g.us",
      senderJid: "456@s.whatsapp.net",
    });
    expect(sent).toHaveLength(1);
    expect(sent[0].message.text).toContain("This sets the language for the whole group.");
  });

  test("setting a language in a DM stores it and replies in the new language", async () => {
    await seed("Members", "123@s.whatsapp.net", { username: "Tester" });
    const sent = await invokeLanguage({ args: ["ha"] });
    expect(sent).toHaveLength(1);
    expect(sent[0].message.text).toBe("Harshenka yanzu shi ne Hausa.");
    expect((await readDoc("Members", "123@s.whatsapp.net")).lang).toBe("ha");
    expect(await getLang("123@s.whatsapp.net", "123@s.whatsapp.net")).toBe("ha");
  });

  test("language codes are case-insensitive", async () => {
    await seed("Members", "123@s.whatsapp.net", {});
    const sent = await invokeLanguage({ args: ["FR"] });
    expect(sent[0].message.text).toBe("Votre langue est désormais Français.");
    expect((await readDoc("Members", "123@s.whatsapp.net")).lang).toBe("fr");
  });

  test("an unknown code is rejected with the list hint", async () => {
    const sent = await invokeLanguage({ args: ["xx"] });
    expect(sent).toHaveLength(1);
    expect(sent[0].message.text).toBe(
      "Unknown language code: xx. Use -language to see the list.",
    );
    expect(await readDoc("Members", "123@s.whatsapp.net")).toBeUndefined();
  });

  test("a non-admin cannot set the group language", async () => {
    await seed("Groups", "123@g.us", { lang: "en" });
    const sent = await invokeLanguage({
      args: ["fr"],
      isGroup: true,
      from: "123@g.us",
      senderJid: "456@s.whatsapp.net",
      isGroupAdmin: false,
      isOwner: false,
    });
    expect(sent).toHaveLength(1);
    expect(sent[0].message.text).toBe("You do not have permission to do that.");
    expect((await readDoc("Groups", "123@g.us")).lang).toBe("en");
  });

  test("a group admin sets the group language and gets a French reply", async () => {
    await seed("Groups", "123@g.us", { lang: "en" });
    const sent = await invokeLanguage({
      args: ["fr"],
      isGroup: true,
      from: "123@g.us",
      senderJid: "456@s.whatsapp.net",
      isGroupAdmin: true,
    });
    expect(sent).toHaveLength(1);
    expect(sent[0].message.text).toBe("Langue du groupe définie sur Français.");
    expect((await readDoc("Groups", "123@g.us")).lang).toBe("fr");
  });

  test("the owner sets the group language without being a group admin", async () => {
    await seed("Groups", "123@g.us", { lang: "en" });
    const sent = await invokeLanguage({
      args: ["es"],
      isGroup: true,
      from: "123@g.us",
      senderJid: "999@s.whatsapp.net",
      isGroupAdmin: false,
      isOwner: true,
    });
    expect(sent).toHaveLength(1);
    expect(sent[0].message.text).toBe("Idioma del grupo cambiado a Español.");
    expect((await readDoc("Groups", "123@g.us")).lang).toBe("es");
  });

  test("the list shows the current group language, not English", async () => {
    await seed("Groups", "123@g.us", { lang: "pt" });
    const sent = await invokeLanguage({
      args: [],
      isGroup: true,
      from: "123@g.us",
      senderJid: "456@s.whatsapp.net",
      lang: "pt",
    });
    expect(sent[0].message.text).toContain("Idioma atual: Português");
  });

  test("a database failure while setting replies with a translated error", async () => {
    const fake = await getFakeDb();
    const original = fake.__collections.Members.updateOne;
    fake.__collections.Members.updateOne = async () => {
      throw new Error("database is down");
    };
    try {
      const sent = await invokeLanguage({ args: ["fr"] });
      expect(sent).toHaveLength(1);
      expect(sent[0].message.text).toBe(
        "Sorry, I encountered an error processing your message. Please try again.",
      );
    } finally {
      fake.__collections.Members.updateOne = original;
    }
  });
});

describe("dispatcher hook contract", () => {
  test("t() returns the exact legacy English strings the dispatcher used", () => {
    expect(t("common.globallyDisabled", "en")).toBe("This command is globally disabled.");
    expect(t("common.useInGroupOnly", "en")).toBe("This command is only applicable in Groups!");
    expect(t("common.onlyAdmin", "en")).toBe("You are not an admin here.");
    expect(t("common.onlyOwner", "en")).toBe("You are not my owner.");
    expect(t("common.commandBlocked", "en")).toBe("Command blocked for this group.");
    expect(t("common.error", "en")).toBe(
      "Sorry, I encountered an error processing your message. Please try again.",
    );
  });

  test("getLang resolves to English for a user with nothing stored, so dispatch is unchanged", async () => {
    expect(await getLang("123@g.us", "456@s.whatsapp.net")).toBe("en");
    expect(await getLang("123@s.whatsapp.net", "123@s.whatsapp.net")).toBe("en");
  });

  test("core/messages.js resolves the language once and attaches it as msgInfoObj.lang", () => {
    const source = fs.readFileSync(
      path.join(repoRoot, "core", "messages.js"),
      "utf8",
    );
    expect(source).toContain("resolvedLang = await getLang(from, senderJid)");
    expect(source).toContain("lang: resolvedLang,");
    expect(source).toContain('t("common.useInGroupOnly", resolvedLang)');
    expect(source).toContain('t("common.error", resolvedLang)');
  });

  test("commands/public/help.js reads the language from msgInfoObj", () => {
    const source = fs.readFileSync(
      path.join(repoRoot, "commands", "public", "help.js"),
      "utf8",
    );
    expect(source).toContain("const lang = msgInfoObj.lang || \"en\"");
    expect(source).toContain('t("menu.hello", lang');
    expect(source).toContain('t(`menu.sections.${s}`');
  });
});
