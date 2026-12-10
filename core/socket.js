import NodeCache from "node-cache";
import makeWASocket, { makeCacheableSignalKeyStore } from "baileys";
import { fetchLatestBaileysVersion, fetchLatestWaWebVersion } from "baileys";
import { HttpsProxyAgent } from "https-proxy-agent";
import { useMongoDBAuthState } from "./auth.js";
import P from "pino";
import groupMetaStore from "../cache/groupMetaStore.js";
import { getGroupMeta } from "../cache/redisCache.js";
// Baileys' default device cache lives 5 min, so the first send to a big group after a quiet spell
// re-queries every member's devices (~1s for 900 users). This one is 24h and Redis-backed.
import userDevicesCache from "../cache/userDevicesCache.js";

const logger = P({ level: "silent" });

// Holds messages the BOT SENT so getMessage() can answer WhatsApp's retry requests
// (a recipient that couldn't decrypt a reply asks the sender to resend it).
const messageCache = new NodeCache({
  stdTTL: 600,
  checkperiod: 60,
  maxKeys: 500,
  useClones: false,
});

// True when this message id is one the BOT itself sent (self-bot loop guard).
export const wasSentByBot = (key) =>
  !!key?.id && messageCache.has(`${key.remoteJid}:${key.id}`);

// Wraps sock.sendMessage so every sent message is remembered. This cache used to be filled with
// INCOMING messages instead, which getMessage() never needs, and it hit its size cap within minutes.
export const cacheOutgoing = (sock, cache) => {
  const send = sock.sendMessage.bind(sock);
  // For senders that use relayMessage directly (sound stickers) and bypass the wrapper below.
  sock.cacheSent = ({ remoteJid, id }, message) => cache.set(`${remoteJid}:${id}`, message);
  sock.sendMessage = async (...args) => {
    const sent = await send(...args);
    try {
      if (sent?.message && sent.key?.id) {
        cache.set(`${sent.key.remoteJid}:${sent.key.id}`, sent.message);
      }
    } catch {
      // cache full/unavailable must never fail a send
    }
    return sent;
  };
  return sock;
};

let authStateCleanup = null;

const socket = async () => {
  // WhatsApp drops the socket with 428/405 when the web client version is
  // stale. Fetch the live version WhatsApp Web itself serves on every
  // connect, fall back to the Baileys repo version, never below the
  // known-good build. The fetch helpers never throw: on failure they
  // quietly return the stale bundled number, so take the newest of every
  // candidate instead of trusting any single one.
  const FALLBACK_VERSION = [2, 3000, 1057928458];
  const withTimeout = (p, ms) =>
    Promise.race([
      p.catch(() => null),
      new Promise((resolve) => setTimeout(() => resolve(null), ms)),
    ]);
  const candidates = [{ version: FALLBACK_VERSION, source: "hardcoded fallback" }];
  const live = await withTimeout(fetchLatestWaWebVersion(), 20000);
  if (live?.version) {
    candidates.push({ version: live.version, source: "web.whatsapp.com live" });
  }
  const repo = await withTimeout(fetchLatestBaileysVersion(), 10000);
  if (repo?.version) {
    candidates.push({ version: repo.version, source: "baileys repo" });
  }
  candidates.sort((a, b) => b.version[2] - a.version[2]);
  const best = candidates[0];
  const version = best.version;
  console.log(`using WA v${version.join(".")} (${best.source})\n`);

  // Cleanup previous auth state if exists (prevents memory leak on reconnect)
  if (authStateCleanup) {
    authStateCleanup();
    authStateCleanup = null;
  }

  // Use custom MongoDB auth state instead of file-based auth
  const { state, saveCreds, cleanup } = await useMongoDBAuthState();
  authStateCleanup = cleanup;

  console.log("✅ Using MongoDB auth state");
  if (state.creds?.me) {
    console.log(`✅ Authenticated as: ${state.creds.me.id}`);
  } else {
    console.log("⚠️ No existing credentials - QR scan required");
  }

  const socketStartTime = Date.now();

  // Route the WhatsApp WebSocket (and media fetches) through the egress proxy
  // when one is configured; direct connections fail in this environment.
  const proxyUrl = process.env.https_proxy || process.env.HTTPS_PROXY;
  const proxyAgent = proxyUrl ? new HttpsProxyAgent(proxyUrl) : undefined;

  const sock = makeWASocket({
    version,
    ...(proxyAgent ? { agent: proxyAgent, fetchAgent: proxyAgent } : {}),
    logger,
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, logger),
    },

    generateHighQualityLinkPreview: true,

    getMessage,
    // memory first, then Redis (covers the seconds after a restart before warm-up finishes)
    cachedGroupMetadata: async (jid) => {
      const hit = groupMetaStore.get(jid);
      if (hit) return hit;
      const meta = await getGroupMeta(jid);
      if (meta) groupMetaStore.set(jid, meta);
      return meta ?? undefined;
    },
    userDevicesCache,
    markOnlineOnConnect: true,
    syncFullHistory: false,
    shouldSyncHistoryMessage: () => false,

    connectTimeoutMs: 60000,
    defaultQueryTimeoutMs: 90000,
    keepAliveIntervalMs: 15000,

    browser: ["Ubuntu", "Chrome", "20.0.04"],
    emitOwnEvents: true, // self-bot mode: owner commands arrive as own messages
    retryRequestDelayMs: 250,
    maxMsgRetryCount: 5,

    uploadTimeoutMs: 60000,

    // keep this minimal
    patchMessageBeforeSending: (msg) => msg,
  });

  async function getMessage(key) {
    try {
      const cacheKey = `${key.remoteJid}:${key.id}`;
      if (messageCache.has(cacheKey)) {
        return messageCache.get(cacheKey);
      }
      return undefined;
    } catch (error) {
      logger.error("Error in getMessage function:", error);
      return undefined;
    }
  }

  cacheOutgoing(sock, messageCache);

  // Enhanced session cleanup on errors
  sock.ev.on("creds.update", async () => {
    try {
      await saveCreds();
      console.log("💾 Credentials saved to MongoDB");
    } catch (error) {
      console.error("Error updating credentials:", error);
    }
  });

  // Clear interval and cleanup on socket close — only clear the module-level
  // ref if it's still ours, else a late close event from a stale socket would
  // wipe out the flush timer/buffer of the socket that already replaced it.
  sock.ws.on("close", () => {
    if (authStateCleanup === cleanup) {
      authStateCleanup();
      authStateCleanup = null;
    } else {
      cleanup();
    }
    messageCache.flushAll();
    console.log("🧹 Socket cleanup completed");
  });

  // Handle connection errors gracefully
  sock.ev.on("connection.update", (update) => {
    if (update.lastDisconnect?.error) {
      const error = update.lastDisconnect.error;
      console.log("Connection error details:", error.message);

      // Clear caches on connection issues
      if (error.message.includes("session") || error.message.includes("prekey")) {
        console.log("Clearing message caches due to session issues...");
        messageCache.flushAll();
      }
    }
  });

  // Add startup time to socket for other functions to use
  sock.startupTime = socketStartTime;

  return sock;
};

export default socket;
