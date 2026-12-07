// AI provider selection (Stage 5).
//
// `-aiprov` stores the choice: Groups.<groupJid>.aiProvider for one group,
// Settings {_id:"aiProvider"} for the global default (used in DMs and in
// groups that never set one). "auto" is the default everywhere.
//
// GPT and DeepSeek are deliberately NOT providers here: they need API keys
// Alphabolt has not provided, so only gemini / groq / auto exist.
//
// Storage is resolved from db/client.js via dynamic import, never from the
// db helpers' module-level bindings: `bun test` shares one module cache
// across test files, so another file may already have loaded those helpers
// bound to its own fake client (same lesson as utils/i18n.js).
const loadCollections = async () => {
  const { default: mdClient } = await import("../db/client.js");
  const db = mdClient.db("MyBotDataDB");
  return { group: db.collection("Groups"), settings: db.collection("Settings") };
};

export const AI_PROVIDERS = ["auto", "gemini", "groq"];
export const DEFAULT_AI_PROVIDER = "auto";

export const normalizeAiProvider = (value) =>
  typeof value === "string" && AI_PROVIDERS.includes(value.toLowerCase().trim())
    ? value.toLowerCase().trim()
    : "auto";

// The global default, for DMs and for groups with no own setting.
// Fail-open to "auto": a database error must never break a chat reply.
export const getGlobalAiProvider = async () => {
  try {
    const { settings } = await loadCollections();
    const doc = await settings.findOne({ _id: "aiProvider" }, { projection: { provider: 1 } });
    return normalizeAiProvider(doc?.provider);
  } catch (err) {
    console.error("[aiProvider] getGlobalAiProvider failed:", err.message);
    return "auto";
  }
};

// One group's own setting, or "auto" when the group never set one.
export const getGroupAiProvider = async (groupJid) => {
  try {
    const { group } = await loadCollections();
    const doc = await group.findOne({ _id: groupJid }, { projection: { aiProvider: 1 } });
    return normalizeAiProvider(doc?.aiProvider);
  } catch (err) {
    console.error("[aiProvider] getGroupAiProvider failed:", err.message);
    return "auto";
  }
};

// Resolve the provider for one chat. groupDoc is the Groups document the
// caller already fetched (Bolt passes it); when it is missing the group
// setting is read from the database instead.
export const resolveAiProvider = async ({ isGroup, groupJid, groupDoc } = {}) => {
  if (!isGroup) return getGlobalAiProvider();
  if (groupDoc && typeof groupDoc === "object") return normalizeAiProvider(groupDoc.aiProvider);
  return getGroupAiProvider(groupJid);
};

// Write a provider choice. scope is "group" (Groups doc, expected to exist
// already, like setLang) or "global" (Settings doc, upserted because the
// Settings collection may not have the document yet). Throws on an invalid
// scope or provider, or on a database error, so the caller can reply with
// a translated error instead of crashing.
export const setAiProvider = async (scope, id, provider) => {
  const normalized = typeof provider === "string" ? provider.toLowerCase().trim() : "";
  if (!AI_PROVIDERS.includes(normalized)) {
    throw new Error(`Unsupported AI provider: ${provider}`);
  }
  const { group, settings } = await loadCollections();
  if (scope === "group") {
    if (!id || typeof id !== "string") throw new Error("A group id is required");
    await group.updateOne({ _id: id }, { $set: { aiProvider: normalized } });
  } else if (scope === "global") {
    await settings.updateOne(
      { _id: "aiProvider" },
      { $set: { provider: normalized, updatedAt: new Date() } },
      { upsert: true },
    );
  } else {
    throw new Error(`Invalid AI provider scope: ${scope}`);
  }
  return normalized;
};
