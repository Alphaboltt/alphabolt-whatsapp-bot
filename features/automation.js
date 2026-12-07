// Bot-wide automation switches for Stage 5 (all OFF by default).
//
// Stored in Settings {_id:"automation"}:
//   autoread, typing, record, online, statusreact, statusreply (booleans)
//   statusReactEmoji (default a heart), statusReplyText (default empty)
// Reads are cached briefly in memory and fail open to all-off, so a
// database hiccup never breaks message handling. Writes invalidate the
// cache. Every entry point here catches its own errors: automation must
// fail alone and never take the bot down.
//
// Status restriction (documented): status reactions and replies only go
// to statuses from known senders, meaning a Members document exists for
// the sender. Statuses from strangers get nothing, so the bot never
// reacts to a random number's status.
import { getSettingsDoc, updateSettingsDoc, getMemberDoc } from "../utils/settingsStore.js";
import { getLang, t } from "../utils/i18n.js";

export const AUTOMATION_SWITCHES = [
  "autoread",
  "typing",
  "record",
  "online",
  "statusreact",
  "statusreply",
];

export const DEFAULT_AUTOMATION = {
  autoread: false,
  typing: false,
  record: false,
  online: false,
  statusreact: false,
  statusreply: false,
  statusReactEmoji: "❤️",
  statusReplyText: "",
};

const AUTOMATION_DOC_ID = "automation";
const CACHE_TTL_MS = 30 * 1000;
let cache = { doc: null, expiresAt: 0 };

export const clearAutomationCache = () => {
  cache = { doc: null, expiresAt: 0 };
};

export const getAutomationSettings = async () => {
  if (cache.doc !== null && Date.now() < cache.expiresAt) return { ...cache.doc };
  try {
    const stored = (await getSettingsDoc(AUTOMATION_DOC_ID)) || {};
    const doc = { ...DEFAULT_AUTOMATION };
    for (const key of AUTOMATION_SWITCHES) {
      if (typeof stored[key] === "boolean") doc[key] = stored[key];
    }
    if (typeof stored.statusReactEmoji === "string" && stored.statusReactEmoji.trim())
      doc.statusReactEmoji = stored.statusReactEmoji.trim();
    if (typeof stored.statusReplyText === "string") doc.statusReplyText = stored.statusReplyText;
    cache = { doc, expiresAt: Date.now() + CACHE_TTL_MS };
    return { ...doc };
  } catch (err) {
    console.error("[automation] getAutomationSettings failed:", err.message);
    return { ...DEFAULT_AUTOMATION };
  }
};

export const isAutomationOn = async (name) => {
  if (!AUTOMATION_SWITCHES.includes(name)) return false;
  try {
    const settings = await getAutomationSettings();
    return settings[name] === true;
  } catch {
    return false;
  }
};

export const setAutomationSwitch = async (name, on) => {
  if (!AUTOMATION_SWITCHES.includes(name)) throw new Error(`Unknown automation switch: ${name}.`);
  await updateSettingsDoc(AUTOMATION_DOC_ID, { [name]: !!on });
  cache = { doc: null, expiresAt: 0 };
  return !!on;
};

export const setStatusReactEmoji = async (emoji) => {
  const value = String(emoji || "").trim();
  if (!value) throw new Error("Give one emoji to react with.");
  await updateSettingsDoc(AUTOMATION_DOC_ID, { statusReactEmoji: value });
  cache = { doc: null, expiresAt: 0 };
  return value;
};

export const setStatusReplyText = async (text) => {
  const value = String(text || "").trim();
  if (!value) throw new Error("Give some text to reply with.");
  await updateSettingsDoc(AUTOMATION_DOC_ID, { statusReplyText: value });
  cache = { doc: null, expiresAt: 0 };
  return value;
};

// --- Always online -------------------------------------------------------
// One 30-second timer, started once. Starting again while it runs is a
// no-op, so a reconnect can never stack duplicate timers.
let onlineTimer = null;
let onlineSock = null;

export const isAlwaysOnlineActive = () => onlineTimer !== null;

export const startAlwaysOnline = (sock) => {
  if (onlineTimer !== null) return false;
  if (!sock?.sendPresenceUpdate) return false;
  onlineSock = sock;
  const markAvailable = () => {
    try {
      onlineSock?.sendPresenceUpdate("available")?.catch?.(() => {});
    } catch {
      /* presence is best-effort */
    }
  };
  markAvailable();
  onlineTimer = setInterval(markAvailable, 30 * 1000);
  if (typeof onlineTimer.unref === "function") onlineTimer.unref();
  return true;
};

export const stopAlwaysOnline = () => {
  if (onlineTimer === null) return false;
  clearInterval(onlineTimer);
  onlineTimer = null;
  onlineSock = null;
  return true;
};

// Called on connect: start the timer only when the switch is ON.
export const maybeStartAlwaysOnline = async (sock) => {
  try {
    if (await isAutomationOn("online")) return startAlwaysOnline(sock);
    return false;
  } catch {
    return false;
  }
};

// --- Typing / recording presence ------------------------------------------
// Sends composing/recording presence for a non-command message, then
// "paused" after a short delay. Fire-and-forget; never throws.
export const showTypingPresence = async (sock, jid, kind = "composing") => {
  try {
    if (!sock?.sendPresenceUpdate || !jid) return;
    await sock.sendPresenceUpdate(kind, jid);
    setTimeout(() => {
      try {
        sock.sendPresenceUpdate("paused", jid)?.catch?.(() => {});
      } catch {
        /* best-effort */
      }
    }, 2000);
  } catch {
    /* best-effort */
  }
};

// --- Status updates --------------------------------------------------------
// Extract the plain text of a message (caption included), "" when none.
export const extractMessageText = (msg) => {
  const m = msg?.message || {};
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    ""
  );
};

export const isKnownSender = async (senderJid) => {
  if (!senderJid || typeof senderJid !== "string") return false;
  try {
    const doc = await getMemberDoc(senderJid);
    return !!doc;
  } catch {
    return false;
  }
};

// Handle one status@broadcast message. Returns {reacted, replied}.
// Reactions and replies only happen for known senders (see header note).
export const handleStatusUpdate = async (sock, msg) => {
  const result = { reacted: false, replied: false };
  try {
    if (!sock || msg?.key?.remoteJid !== "status@broadcast") return result;
    const senderJid = msg.key.participant || msg.key.remoteJidAlt || null;
    if (!senderJid) return result;
    if (!(await isKnownSender(senderJid))) return result;

    const settings = await getAutomationSettings();
    if (settings.statusreact) {
      try {
        await sock.sendMessage("status@broadcast", {
          react: { text: settings.statusReactEmoji || "❤️", key: msg.key },
        });
        result.reacted = true;
      } catch (err) {
        console.error("[automation] status react failed:", err.message);
      }
    }
    if (settings.statusreply && settings.statusReplyText) {
      try {
        await sock.sendMessage(senderJid, { text: settings.statusReplyText }, { quoted: msg });
        result.replied = true;
      } catch (err) {
        console.error("[automation] status reply failed:", err.message);
      }
    }
    return result;
  } catch (err) {
    console.error("[automation] handleStatusUpdate failed:", err.message);
    return result;
  }
};

// Translation helper for automation replies that only have a group JID.
export const automationLang = async (chatJid) => {
  try {
    return await getLang(chatJid, null);
  } catch {
    return "en";
  }
};

export { t };
