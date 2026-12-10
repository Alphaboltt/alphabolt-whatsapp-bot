// View-once reveal support (owner-requested, 2026-12-08).
//
// The -vv command replies to a view-once image/video and re-sends it as
// normal media. A quoted view-once message does not always carry the
// downloadable media keys, so recent view-once messages are also kept in
// a small in-memory cache (same pattern as features/antiDelete.js):
// keyed by message id, 10-minute TTL, never persisted to disk or the
// database. The cache holds the raw message object only so Baileys can
// download the media when the owner asks; nothing is saved or forwarded
// anywhere on its own.

const TTL_MS = 10 * 60 * 1000;
const MAX_ENTRIES = 200;

// messageId -> { msg, at }
const cache = new Map();

export const clearViewOnceCache = () => cache.clear();
export const getViewOnceCacheSize = () => cache.size;

const prune = () => {
  const now = Date.now();
  for (const [id, entry] of cache) {
    if (now - entry.at > TTL_MS) cache.delete(id);
  }
  while (cache.size > MAX_ENTRIES) {
    cache.delete(cache.keys().next().value);
  }
};

// Unwrap viewOnceMessage / viewOnceMessageV2 / viewOnceMessageV2Extension
// (and ephemeral wrappers) down to the inner message content.
export const unwrapMessage = (message) => {
  let current = message;
  for (let depth = 0; depth < 5 && current; depth++) {
    const inner =
      current.viewOnceMessage?.message ||
      current.viewOnceMessageV2?.message ||
      current.viewOnceMessageV2Extension?.message ||
      current.ephemeralMessage?.message;
    if (!inner) break;
    current = inner;
  }
  return current || null;
};

// True when the message content is view-once media: either wrapped in a
// viewOnce* envelope, or a plain image/video carrying the viewOnce flag.
export const isViewOnceMedia = (message) => {
  if (!message) return false;
  if (
    message.viewOnceMessage ||
    message.viewOnceMessageV2 ||
    message.viewOnceMessageV2Extension
  ) {
    const inner = unwrapMessage(message);
    return !!(inner?.imageMessage || inner?.videoMessage);
  }
  const inner = unwrapMessage(message);
  return !!(
    inner?.imageMessage?.viewOnce || inner?.videoMessage?.viewOnce
  );
};

// "image" | "video" | null for a (possibly wrapped) message content.
export const viewOnceKind = (message) => {
  const inner = unwrapMessage(message);
  if (inner?.imageMessage) return "image";
  if (inner?.videoMessage) return "video";
  return null;
};

// Called from core/events.js for every incoming message. Only view-once
// media is cached; everything else is ignored. Fail-open, never throws.
// The media is downloaded immediately: WhatsApp strips the media keys
// from view-once messages once opened (and from the sender's own synced
// copy), so waiting until -vv runs is too late. Buffer held in memory
// only, same 10-minute TTL.
export const recordViewOnce = (msg, sock) => {
  try {
    const id = msg?.key?.id;
    if (!id || !isViewOnceMedia(msg?.message)) return false;
    const entry = { msg, buffer: null, kind: viewOnceKind(msg.message), at: Date.now() };
    cache.set(id, entry);
    prune();
    import("baileys")
      .then(({ downloadMediaMessage }) =>
        downloadMediaMessage(
          { ...msg, message: unwrapMessage(msg.message) },
          "buffer",
          {},
          sock ? { reuploadRequest: sock.updateMediaMessage } : {},
        ),
      )
      .then((buffer) => {
        if (buffer?.length) entry.buffer = buffer;
      })
      .catch((err) => console.error("[vv] eager download failed:", err.message));
    return true;
  } catch {
    return false;
  }
};

export const getCachedViewOnceEntry = (messageId) => {
  if (!messageId) return null;
  prune();
  return cache.get(messageId) || null;
};

export const getCachedViewOnce = (messageId) => {
  if (!messageId) return null;
  prune();
  return cache.get(messageId)?.msg || null;
};
