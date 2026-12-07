// Multi-language (i18n) foundation — Stage 5 of the transformation.
//
// One lookup function, t(), for every user-facing string the bot sends.
// Language files live in lang/<code>.json (nested JSON, dot-path keys).
// Storage is two MongoDB fields, both read through the existing db helpers:
//   Groups.<groupJid>.lang   — the language for a whole group
//   Members.<userJid>.lang   — one user's own language
// Resolution order: group first, then user, then English. Nothing here
// changes any command's behaviour for a user who never sets a language.
//
// Rules this module follows:
// - t() never throws. A missing key falls back to English, then to the
//   fallback argument, then to the key itself.
// - getLang() is fail-open: any database error returns "en", and results
//   are cached in memory for 5 minutes so dispatch is not slowed down.
// - A feature that throws must fail alone and never take the bot down:
//   every database call here is wrapped, and callers must never let a
//   language failure break dispatch.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// The database collections are resolved lazily (dynamic import), never
// statically: utils/i18n.js is imported by the dispatcher and by tests,
// and a static import of db/groupData.js would pull in db/client.js —
// which connects to MongoDB on import — before a test file's mock of it
// is registered, so tests would touch the live database. Dynamic import
// keeps the mock working (same pattern as utils/pluginManager.js).
// The collections are resolved from the client on every call, not taken
// from the db helpers' module-level bindings: `bun test` shares one
// module cache across test files, so another file may already have loaded
// db/groupData.js bound to its own fake client. Resolving fresh here
// always uses the client this caller sees. In production the dispatcher
// has already loaded the real client, so this is just a registry lookup.
const loadCollections = async () => {
  const { default: mdClient } = await import("../db/client.js");
  const db = mdClient.db("MyBotDataDB");
  return { group: db.collection("Groups"), member: db.collection("Members") };
};

export const SUPPORTED_LANGS = {
  en: "English",
  ha: "Hausa",
  fr: "Français",
  es: "Español",
  pt: "Português",
  hi: "हिन्दी",
};

export const DEFAULT_LANG = "en";

// Short in-memory TTL for resolved languages: a language change shows up
// within minutes, and a normal chat costs no database read per message.
export const LANG_CACHE_TTL_MS = 5 * 60 * 1000;

const LANG_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "lang");

const loadLangFile = (code) => {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(LANG_DIR, `${code}.json`), "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    return {};
  } catch (err) {
    console.error(`[i18n] Could not load lang/${code}.json:`, err.message);
    return {};
  }
};

// Loaded once at import time. The files are small and static; a later
// worker that adds keys edits the JSON and restarts (or reloads) the bot.
const STRINGS = {};
for (const code of Object.keys(SUPPORTED_LANGS)) STRINGS[code] = loadLangFile(code);

// Set one flat dot-path key ("stage5.games.quizTitle") into a nested
// table, creating intermediate objects as needed.
const setNested = (table, key, value) => {
  const parts = key.split(".");
  let node = table;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    if (node[part] == null || typeof node[part] !== "object") node[part] = {};
    node = node[part];
  }
  node[parts[parts.length - 1]] = value;
};

// Merge a translation manifest into the loaded strings. A manifest is the
// format later workers deliver (see LANGUAGE-SYSTEM.md):
//   { "en": { "stage5.<area>.<key>": "text", ... }, "fr": { ... }, ... }
// Only known language codes and string values are merged; anything else is
// ignored. Returns how many keys were merged. Never throws.
export const mergeTranslationManifest = (manifest) => {
  try {
    if (!manifest || typeof manifest !== "object") return 0;
    let merged = 0;
    for (const [code, flat] of Object.entries(manifest)) {
      if (!SUPPORTED_LANGS[code] || !flat || typeof flat !== "object") continue;
      for (const [key, value] of Object.entries(flat)) {
        if (typeof key !== "string" || !key || typeof value !== "string") continue;
        setNested(STRINGS[code], key, value);
        merged += 1;
      }
    }
    return merged;
  } catch (err) {
    console.error("[i18n] mergeTranslationManifest failed:", err.message);
    return 0;
  }
};

// Pick up any translation manifests already on disk
// (lang/stage5-<area>.translations.json). A bad file is logged and skipped;
// it never stops the bot from starting.
try {
  for (const file of fs.readdirSync(LANG_DIR)) {
    if (!/^stage5-.*\.translations\.json$/.test(file)) continue;
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(LANG_DIR, file), "utf8"));
      const merged = mergeTranslationManifest(manifest);
      console.log(`[i18n] Loaded ${merged} keys from lang/${file}`);
    } catch (err) {
      console.error(`[i18n] Could not load lang/${file}:`, err.message);
    }
  }
} catch (err) {
  console.error("[i18n] Could not scan lang/ for manifests:", err.message);
}

const lookup = (table, key) => {
  if (!table || typeof key !== "string" || key.length === 0) return undefined;
  let node = table;
  for (const part of key.split(".")) {
    if (node == null || typeof node !== "object") return undefined;
    node = node[part];
  }
  return typeof node === "string" ? node : undefined;
};

const interpolate = (text, vars) => {
  if (!vars || typeof vars !== "object") return text;
  return text.replace(/\{(\w+)\}/g, (match, name) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match,
  );
};

// t(key, lang, vars, fallback)
//   key      — dot path, e.g. "common.error" or "stage5.games.quizTitle"
//   lang     — language code; anything unsupported falls back to English
//   vars     — replaces {name} style placeholders; unknown placeholders
//              are left as-is so a typo never eats the sentence
//   fallback — returned when the key is missing in every language;
//              defaults to the key itself
// Never throws.
export const t = (key, lang = "en", vars = {}, fallback = null) => {
  try {
    const code = typeof lang === "string" && SUPPORTED_LANGS[lang] ? lang : "en";
    const hit = lookup(STRINGS[code], key) ?? lookup(STRINGS.en, key);
    if (hit === undefined) return fallback ?? (typeof key === "string" ? key : "");
    return interpolate(hit, vars);
  } catch {
    try {
      return fallback ?? (typeof key === "string" ? key : "");
    } catch {
      return "";
    }
  }
};

// "chatJid|senderJid" -> { lang, expiresAt }
const langCache = new Map();

// Tests and admin tooling can drop the cache (for example after a direct
// database edit). Normal code never needs to call this.
export const clearLangCache = () => langCache.clear();

const readStoredLang = (doc) => {
  const code = doc?.lang;
  return typeof code === "string" && SUPPORTED_LANGS[code] ? code : null;
};

// Resolve the language for one incoming message.
//   chatJid   — the chat the message arrived in (group JID or DM JID)
//   senderJid — who sent it
// Group language wins over the sender's own language; a DM has no group
// setting, so the sender's language applies. Fail-open: any database
// error returns "en". Never throws.
export const getLang = async (chatJid, senderJid) => {
  try {
    const cacheKey = `${chatJid || ""}|${senderJid || ""}`;
    const cached = langCache.get(cacheKey);
    if (cached && Date.now() < cached.expiresAt) return cached.lang;

    let lang = null;
    const { group, member } = await loadCollections();
    if (typeof chatJid === "string" && chatJid.endsWith("@g.us")) {
      const groupDoc = await group.findOne({ _id: chatJid }, { projection: { lang: 1 } });
      lang = readStoredLang(groupDoc);
    }
    if (!lang && senderJid) {
      const memberDoc = await member.findOne({ _id: senderJid }, { projection: { lang: 1 } });
      lang = readStoredLang(memberDoc);
    }
    lang = lang || "en";

    langCache.set(cacheKey, { lang, expiresAt: Date.now() + LANG_CACHE_TTL_MS });
    return lang;
  } catch (err) {
    console.error("[i18n] getLang failed, falling back to English:", err.message);
    return "en";
  }
};

// Write a language setting. scope is "group" (Groups doc) or "user"
// (Members doc). Throws on an invalid scope or an unsupported code, so the
// caller can tell the user the code was wrong; a database error also
// throws and the caller replies with a translated error instead.
// Invalidates every cached entry that could carry this id.
//
// The target document is expected to exist already: the dispatcher creates
// the member document (upsert) and the group document (on first metadata
// fetch) before any command runs, exactly like the -toggle command assumes.
// If the document does not exist, the write matches nothing and the
// language stays English.
export const setLang = async (scope, id, code) => {
  if (scope !== "group" && scope !== "user") {
    throw new Error(`Invalid language scope: ${scope}`);
  }
  if (!code || !SUPPORTED_LANGS[code]) {
    throw new Error(`Unsupported language code: ${code}`);
  }
  if (!id || typeof id !== "string") {
    throw new Error("A chat or user id is required to set a language");
  }
  const { group, member } = await loadCollections();
  const collection = scope === "group" ? group : member;
  await collection.updateOne({ _id: id }, { $set: { lang: code } });
  for (const key of [...langCache.keys()]) {
    if (key.startsWith(`${id}|`) || key.endsWith(`|${id}`)) langCache.delete(key);
  }
  return true;
};
