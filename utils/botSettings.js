// Bot-wide owner settings for Stage 5: sudo list, command mode, runtime prefix.
//
// All three live in the Settings collection, read through
// utils/settingsStore.js (dynamic client resolution, see that file).
// Reads are cached briefly in memory and fail open to the defaults, so a
// database hiccup never breaks dispatch. Writes invalidate the cache, so
// a change takes effect without a restart.
//
// Sudo is for trusted helpers only, not group admins: a sudo user passes
// the owner gate in the dispatcher (utils/roles.js re-exports isSudoJid),
// but sudo does not grant group-admin rights anywhere.
import { getSettingsDoc, updateSettingsDoc } from "./settingsStore.js";

const SUDO_DOC_ID = "sudo";
const MODE_DOC_ID = "botMode";
const PREFIX_DOC_ID = "botPrefix";

export const DEFAULT_BOT_MODE = "public";
export const DEFAULT_BOT_PREFIX = process.env.PREFIX || "-";
export const BOT_MODES = ["public", "private"];

// Exactly one printable, non-alphanumeric, non-space character.
// Letters, digits, spaces and multi-character input are refused.
export const isValidPrefix = (char) =>
  typeof char === "string" &&
  char.length === 1 &&
  char.charCodeAt(0) > 32 &&
  char.charCodeAt(0) < 127 &&
  !/[A-Za-z0-9]/.test(char);

let sudoCache = { list: null, expiresAt: 0 };
let modeCache = { mode: null, expiresAt: 0 };
let prefixCache = { prefix: null, expiresAt: 0 };

const SUDO_CACHE_TTL_MS = 60 * 1000;
const MODE_CACHE_TTL_MS = 60 * 1000;
const PREFIX_CACHE_TTL_MS = 60 * 1000;

export const clearBotSettingsCache = () => {
  sudoCache = { list: null, expiresAt: 0 };
  modeCache = { mode: null, expiresAt: 0 };
  prefixCache = { prefix: null, expiresAt: 0 };
};

// Normalise a phone number (digits, optional leading +) or a bare JID into
// a full @s.whatsapp.net JID. Returns "" when the input is not usable.
export const normalizeSudoJid = (input) => {
  if (!input || typeof input !== "string") return "";
  const trimmed = input.trim();
  if (trimmed.includes("@")) return trimmed;
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length < 7) return "";
  return `${digits}@s.whatsapp.net`;
};

export const getSudoList = async () => {
  if (sudoCache.list !== null && Date.now() < sudoCache.expiresAt) return [...sudoCache.list];
  try {
    const doc = await getSettingsDoc(SUDO_DOC_ID);
    const list = Array.isArray(doc?.jids) ? doc.jids.filter((j) => typeof j === "string") : [];
    sudoCache = { list, expiresAt: Date.now() + SUDO_CACHE_TTL_MS };
    return [...list];
  } catch (err) {
    console.error("[botSettings] getSudoList failed:", err.message);
    return [];
  }
};

export const addSudo = async (input) => {
  const jid = normalizeSudoJid(input);
  if (!jid) throw new Error("That does not look like a phone number.");
  const list = await getSudoList();
  if (list.includes(jid)) return { added: false, jid, list };
  const next = [...list, jid];
  await updateSettingsDoc(SUDO_DOC_ID, { jids: next });
  sudoCache = { list: next, expiresAt: Date.now() + SUDO_CACHE_TTL_MS };
  return { added: true, jid, list: next };
};

export const removeSudo = async (input) => {
  const jid = normalizeSudoJid(input);
  if (!jid) throw new Error("That does not look like a phone number.");
  const list = await getSudoList();
  if (!list.includes(jid)) return { removed: false, jid, list };
  const next = list.filter((j) => j !== jid);
  await updateSettingsDoc(SUDO_DOC_ID, { jids: next });
  sudoCache = { list: next, expiresAt: Date.now() + SUDO_CACHE_TTL_MS };
  return { removed: true, jid, list: next };
};

export const isSudoJid = async (jid, altJid) => {
  if (!jid && !altJid) return false;
  try {
    const list = await getSudoList();
    if (list.length === 0) return false;
    return list.includes(jid) || list.includes(altJid);
  } catch {
    return false;
  }
};

export const getBotMode = async () => {
  if (modeCache.mode !== null && Date.now() < modeCache.expiresAt) return modeCache.mode;
  try {
    const doc = await getSettingsDoc(MODE_DOC_ID);
    const mode = BOT_MODES.includes(doc?.mode) ? doc.mode : DEFAULT_BOT_MODE;
    modeCache = { mode, expiresAt: Date.now() + MODE_CACHE_TTL_MS };
    return mode;
  } catch (err) {
    console.error("[botSettings] getBotMode failed:", err.message);
    return DEFAULT_BOT_MODE;
  }
};

export const setBotMode = async (mode) => {
  const next = String(mode || "").toLowerCase();
  if (!BOT_MODES.includes(next)) throw new Error(`Mode must be public or private, not ${mode}.`);
  await updateSettingsDoc(MODE_DOC_ID, { mode: next });
  modeCache = { mode: next, expiresAt: Date.now() + MODE_CACHE_TTL_MS };
  return next;
};

// Pure gate check, used by the dispatcher and by tests: in private mode
// only the owner (or a sudo user) may run commands.
export const isAllowedInMode = (mode, isOwnerOrSudo) => mode !== "private" || !!isOwnerOrSudo;

export const getBotPrefix = async () => {
  if (prefixCache.prefix !== null && Date.now() < prefixCache.expiresAt) return prefixCache.prefix;
  try {
    const doc = await getSettingsDoc(PREFIX_DOC_ID);
    const stored = doc?.prefix;
    const prefix = isValidPrefix(stored) ? stored : DEFAULT_BOT_PREFIX;
    prefixCache = { prefix, expiresAt: Date.now() + PREFIX_CACHE_TTL_MS };
    return prefix;
  } catch (err) {
    console.error("[botSettings] getBotPrefix failed:", err.message);
    return DEFAULT_BOT_PREFIX;
  }
};

export const setBotPrefix = async (char) => {
  if (!isValidPrefix(char)) {
    throw new Error("Prefix must be exactly one character, not a letter, digit or space.");
  }
  await updateSettingsDoc(PREFIX_DOC_ID, { prefix: char });
  prefixCache = { prefix: char, expiresAt: Date.now() + PREFIX_CACHE_TTL_MS };
  return char;
};
