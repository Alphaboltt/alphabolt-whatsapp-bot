// Anti-delete for Stage 5 (per-group toggle, OFF by default).
//
// An in-memory cache only: recent messages per group, at most 100 per
// group, 10-minute TTL, never persisted to disk or to the database, and
// media bytes are never cached, only text and captions. When a cached
// message is deleted and the group's isAntiDeleteOn toggle is ON, the
// text is re-posted back into THE SAME group only, labelled as a deleted
// message with the sender's name. Never forwarded to a DM, never to
// another group. Re-posting happens no matter who deleted the message;
// the toggle itself is admin-only (-toggle antidelete).
//
// A deleted message arrives as a protocolMessage of type REVOKE (0).
// The deleted message's key is in protocolMessage.key.
import { getGroupDoc } from "../utils/settingsStore.js";
import { getLang, t } from "../utils/i18n.js";

const MAX_PER_GROUP = 100;
const TTL_MS = 10 * 60 * 1000;

// groupJid -> Map<messageId, { senderJid, senderName, text, kind, at }>
const cache = new Map();

export const clearAntiDeleteCache = () => cache.clear();

export const getAntiDeleteCacheSize = (groupJid) => cache.get(groupJid)?.size || 0;

const prune = (groupJid) => {
  const entries = cache.get(groupJid);
  if (!entries) return;
  const now = Date.now();
  for (const [id, entry] of entries) {
    if (now - entry.at > TTL_MS) entries.delete(id);
  }
  while (entries.size > MAX_PER_GROUP) {
    const oldest = entries.keys().next().value;
    entries.delete(oldest);
  }
  if (entries.size === 0) cache.delete(groupJid);
};

const messageKind = (msg) => {
  const m = msg?.message || {};
  if (m.imageMessage) return "image";
  if (m.videoMessage) return "video";
  if (m.audioMessage) return "audio";
  if (m.stickerMessage) return "sticker";
  if (m.documentMessage) return "document";
  return "text";
};

const messageText = (msg) => {
  const m = msg?.message || {};
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    ""
  );
};

// Record one incoming group message in the in-memory cache. Text and
// captions only; media bytes are never stored. Never throws.
export const recordMessage = (msg) => {
  try {
    const groupJid = msg?.key?.remoteJid;
    const id = msg?.key?.id;
    if (!groupJid || !groupJid.endsWith("@g.us") || !id) return false;
    if (msg?.key?.fromMe) return false;
    let entries = cache.get(groupJid);
    if (!entries) {
      entries = new Map();
      cache.set(groupJid, entries);
    }
    entries.set(id, {
      senderJid: msg.key.participant || msg.key.remoteJid,
      senderName: msg.pushName || "",
      text: messageText(msg),
      kind: messageKind(msg),
      at: Date.now(),
    });
    prune(groupJid);
    return true;
  } catch {
    return false;
  }
};

// True when this upsert is a delete (revoke) protocol message.
export const isDeleteProtocol = (msg) => {
  const proto = msg?.message?.protocolMessage;
  if (!proto) return false;
  return proto.type === 0 || proto.type === "REVOKE";
};

// The key of the message that was deleted, or null.
export const deletedMessageKey = (msg) => {
  const proto = msg?.message?.protocolMessage;
  if (!proto || !isDeleteProtocol(msg)) return null;
  return proto.key || null;
};

export const isAntiDeleteOn = async (groupJid) => {
  try {
    const doc = await getGroupDoc(groupJid);
    return doc?.isAntiDeleteOn === true;
  } catch {
    return false;
  }
};

// Handle a delete protocol message. Returns { reposted, reason }.
// reposted is true only when the text went back into the same group.
export const handleDeletedMessage = async (sock, msg) => {
  try {
    const key = deletedMessageKey(msg);
    if (!key) return { reposted: false, reason: "not-a-delete" };
    const groupJid = key.remoteJid || msg?.key?.remoteJid;
    if (!groupJid || !groupJid.endsWith("@g.us")) return { reposted: false, reason: "not-a-group" };
    if (!(await isAntiDeleteOn(groupJid))) return { reposted: false, reason: "toggle-off" };
    prune(groupJid);
    const cached = cache.get(groupJid)?.get(key.id);
    if (!cached) return { reposted: false, reason: "not-cached" };

    let lang = "en";
    try {
      lang = await getLang(groupJid, cached.senderJid);
    } catch {
      lang = "en";
    }
    const name = cached.senderName || cached.senderJid.split("@")[0];
    const text = cached.text
      ? t(
          "stage5.groups.antiDeleteRepost",
          lang,
          { name, text: cached.text },
          `Deleted message from ${name}: ${cached.text}`,
        )
      : t(
          "stage5.groups.antiDeleteMedia",
          lang,
          { name, kind: cached.kind },
          `A ${cached.kind} from ${name} was deleted.`,
        );
    await sock.sendMessage(groupJid, { text, mentions: [cached.senderJid] });
    return { reposted: true, reason: "ok" };
  } catch (err) {
    console.error("[antiDelete] handleDeletedMessage failed:", err.message);
    return { reposted: false, reason: "error" };
  }
};
