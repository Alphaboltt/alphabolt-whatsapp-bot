// Pluggable session storage (Stage 6).
//
// The WhatsApp login (Baileys creds + signal keys) used to live only in
// MongoDB. This module is the one place that picks where it lives now:
//
//   SESSION_STORE=mongodb   (default)  MongoDB, database MyBotDataDB,
//                                      collection AuthState, docs {_id, value}
//   SESSION_STORE=file                 Local files, one file per key, see
//                                      utils/fileSessionStore.js
//
// Every store behind this factory exposes the same auth-state shape
// Baileys expects:
//   useAuthState() -> { state: { creds, keys: { get, set } }, saveCreds, cleanup }
// plus clear() and getStats() helpers with the same result shapes.
//
//   createSessionStore()   -> { name, path?, useAuthState, clear, getStats }
//   useSessionAuthState()  -> the auth state for the configured store
//
// An unknown SESSION_STORE value fails loudly at startup instead of
// silently falling back to a store the deployer did not ask for. A
// storage failure fails loudly too: it throws, it never silently drops
// session data.
//
// The MongoDB implementation below is the code that used to live in
// core/auth.js, moved here unchanged in behaviour. core/auth.js is now a
// thin wiring layer over this factory so existing imports keep working.
import path from "node:path";
import { BufferJSON, initAuthCreds, proto } from "baileys";
import mdClient from "../db/client.js";
import { decodeSessionId, validateSessionBundle } from "./sessionBundle.js";
import { useFileAuthState, clearFileAuthState, getFileAuthStateStats } from "./fileSessionStore.js";

const FLUSH_INTERVAL_MS = 5000; // non-critical flush
const MAX_BUFFER_SIZE = 500; // safety cap

const SUPPORTED_STORES = ["mongodb", "file"];
const DEFAULT_STORE = "mongodb";
const DEFAULT_FILE_PATH = "data/session";

// Which store to use. Unknown values throw: silently using the wrong
// store could strand a live login in a place nobody looks.
const resolveSessionStoreName = (raw = process.env.SESSION_STORE) => {
  const name = (raw || DEFAULT_STORE).trim().toLowerCase();
  if (!SUPPORTED_STORES.includes(name)) {
    throw new Error(
      `Unknown SESSION_STORE "${raw}". Use "mongodb" or "file".`,
    );
  }
  return name;
};

// Where the file store lives. Relative paths resolve against the working
// directory (the repo root when the bot runs normally).
const resolveSessionStorePath = (raw = process.env.SESSION_STORE_PATH) => {
  const value = (raw || "").trim() || DEFAULT_FILE_PATH;
  return path.resolve(value);
};

// ── SESSION_ID import (alphalogs.site/pair) ───────────────────────────────
// Shared by both stores. If the bot has no session yet and SESSION_ID is
// set (ALPHABOLT~<base64>), decode it and write it in once, then the bot
// connects with it like a normally paired session. Never overwrites an
// existing session. Remove SESSION_ID from the deploy env after the first
// successful boot.
//
// hasCreds: async () => true when a session already exists.
// writeEntries: async ([[key, value], ...]) => persist creds + keys.
// The bundle is validated BEFORE anything is written. A malformed,
// wrong-version, unregistered or non-ALPHABOLT~ value is refused with a
// clear log line; the bot does not crash and the existing session (or the
// empty one, when there is none yet) is left untouched, so the bot can
// still pair normally.
const importSessionIdIfNeeded = async ({ hasCreds, writeEntries }) => {
  const raw = process.env.SESSION_ID;
  if (!raw) return { imported: false };
  if (!raw.startsWith("ALPHABOLT~")) {
    console.log("⚠️ SESSION_ID set but not an ALPHABOLT~ value — ignoring.");
    return { imported: false };
  }
  try {
    if (await hasCreds()) {
      console.log("ℹ️ Session already exists — SESSION_ID ignored (remove it from env).");
      return { imported: false };
    }
    const bundle = decodeSessionId(raw);
    const check = validateSessionBundle(bundle);
    if (!check.ok) {
      console.log(`❌ SESSION_ID refused: ${check.error} Remove it from env and pair normally.`);
      return { imported: false };
    }
    const entries = [["creds", bundle.creds], ...Object.entries(bundle.keys || {})];
    await writeEntries(entries);
    const keyCount = entries.length - 1;
    console.log(`✅ Imported SESSION_ID (creds + ${keyCount} keys). Remove SESSION_ID from env.`);
    return { imported: true, keyCount };
  } catch (err) {
    console.log("❌ SESSION_ID could not be imported:", err.message);
    return { imported: false };
  }
};

// ── MongoDB store (moved from core/auth.js, behaviour unchanged) ──────────
const useMongoAuthState = async () => {
  const collection = mdClient.db("MyBotDataDB").collection("AuthState");

  await importSessionIdIfNeeded({
    hasCreds: async () => Boolean((await collection.findOne({ _id: "creds" }))?.value),
    writeEntries: async (entries) => {
      const ops = entries.map(([key, value]) => ({
        updateOne: {
          filter: { _id: key },
          update: { $set: { value: JSON.stringify(value, BufferJSON.replacer) } },
          upsert: true,
        },
      }));
      await collection.bulkWrite(ops, { ordered: false });
    },
  });

  // in-memory buffer for non-critical writes
  const buffer = new Map();
  let flushTimer = null;

  const CRITICAL_PREFIXES = ["creds", "session", "pre-key", "sender-key"];

  const isCritical = (key) => CRITICAL_PREFIXES.some((p) => key.startsWith(p));

  // ───────────────── READ ─────────────────
  const readData = async (key) => {
    const doc = await collection.findOne({ _id: key });
    if (!doc?.value) return null;
    return JSON.parse(doc.value, BufferJSON.reviver);
  };

  // ───────────────── WRITE (critical) ─────────────────
  const writeCriticalBulk = async (ops) => {
    if (!ops.length) return;
    await collection.bulkWrite(ops, { ordered: false });
  };

  // ───────────────── BUFFER (non-critical) ─────────────────
  const bufferWrite = (key, value) => {
    buffer.set(key, value);

    if (buffer.size >= MAX_BUFFER_SIZE) {
      flushBuffer().catch(() => {});
    }
  };

  const flushBuffer = async () => {
    if (!buffer.size) return;

    const ops = [];
    for (const [key, value] of buffer) {
      ops.push({
        updateOne: {
          filter: { _id: key },
          update: {
            $set: {
              value: JSON.stringify(value, BufferJSON.replacer),
            },
          },
          upsert: true,
        },
      });
    }

    const entries = [...buffer];
    buffer.clear();
    try {
      await collection.bulkWrite(ops, { ordered: false });
    } catch (err) {
      // put them back (unless newer values arrived meanwhile) so a failed flush isn't silent data loss
      for (const [k, v] of entries) if (!buffer.has(k)) buffer.set(k, v);
      throw err;
    }
  };

  // background flush loop
  flushTimer = setInterval(() => {
    flushBuffer().catch(() => {});
  }, FLUSH_INTERVAL_MS);

  // ───────────────── CREDS ─────────────────
  const creds = (await readData("creds")) || initAuthCreds();

  // ───────────────── STATE ─────────────────
  return {
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          const keys = ids.map((id) => `${type}-${id}`);
          const byKey = {};
          // Non-critical keys can still be waiting in the flush buffer: read those first, else a get
          // within 5s of a set returns stale/missing data.
          const missing = [];
          for (const key of keys) {
            if (buffer.has(key)) byKey[key] = buffer.get(key);
            else missing.push(key);
          }
          if (missing.length) {
            const docs = await collection.find({ _id: { $in: missing } }).toArray();
            for (const doc of docs) {
              if (doc?.value) byKey[doc._id] = JSON.parse(doc.value, BufferJSON.reviver);
            }
          }
          const data = {};
          for (const id of ids) {
            let value = byKey[`${type}-${id}`] ?? null;
            if (type === "app-state-sync-key" && value) {
              value = proto.Message.AppStateSyncKeyData.fromObject(value);
            }
            data[id] = value;
          }
          return data;
        },

        set: async (data) => {
          const criticalOps = [];

          for (const category in data) {
            for (const id in data[category]) {
              const value = data[category][id];
              const key = `${category}-${id}`;

              // Baileys signals deletion (used pre-keys, dropped sessions, ...) with null. These were skipped,
              // so nothing was ever removed. Drop any pending buffered write first so it can't resurrect the key.
              if (value == null) {
                buffer.delete(key);
                criticalOps.push({ deleteOne: { filter: { _id: key } } });
                continue;
              }

              if (isCritical(key)) {
                criticalOps.push({
                  updateOne: {
                    filter: { _id: key },
                    update: {
                      $set: {
                        value: JSON.stringify(value, BufferJSON.replacer),
                      },
                    },
                    upsert: true,
                  },
                });
              } else {
                bufferWrite(key, value);
              }
            }
          }

          await writeCriticalBulk(criticalOps);
        },
      },
    },

    saveCreds: async () => {
      await collection.updateOne(
        { _id: "creds" },
        { $set: { value: JSON.stringify(creds, BufferJSON.replacer) } },
        { upsert: true },
      );
    },

    // Cleanup function to prevent memory leaks on reconnection
    cleanup: () => {
      if (flushTimer) {
        clearInterval(flushTimer);
        flushTimer = null;
      }
      // Flush remaining buffer before clearing
      flushBuffer().catch(() => {});
      buffer.clear();
      console.log("🧹 Auth state cleanup completed");
    },
  };
};

const clearMongoAuthState = async () => {
  try {
    const collection = mdClient.db("MyBotDataDB").collection("AuthState");
    const result = await collection.deleteMany({});
    console.log(`🗑️ Cleared ${result.deletedCount} auth state documents from MongoDB`);
    return result.deletedCount;
  } catch (error) {
    console.error("Error clearing MongoDB auth state:", error);
    return 0;
  }
};

const getMongoAuthStateStats = async () => {
  try {
    const collection = mdClient.db("MyBotDataDB").collection("AuthState");
    const count = await collection.countDocuments();

    // Count by type
    const types = await collection
      .aggregate([
        {
          $project: {
            type: {
              $arrayElemAt: [{ $split: ["$_id", "-"] }, 0],
            },
          },
        },
        {
          $group: {
            _id: "$type",
            count: { $sum: 1 },
          },
        },
      ])
      .toArray();

    return {
      total: count,
      byType: types.reduce((acc, item) => {
        acc[item._id] = item.count;
        return acc;
      }, {}),
    };
  } catch (error) {
    console.error("Error getting auth state stats:", error);
    return { total: 0, byType: {} };
  }
};

// ── Factory ───────────────────────────────────────────────────────────────
const createSessionStore = (options = {}) => {
  const name = resolveSessionStoreName(options.store ?? process.env.SESSION_STORE);
  if (name === "file") {
    const dir = resolveSessionStorePath(options.path ?? process.env.SESSION_STORE_PATH);
    return {
      name,
      path: dir,
      useAuthState: () => useFileAuthState(dir),
      clear: () => clearFileAuthState(dir),
      getStats: () => getFileAuthStateStats(dir),
    };
  }
  return {
    name,
    useAuthState: () => useMongoAuthState(),
    clear: () => clearMongoAuthState(),
    getStats: () => getMongoAuthStateStats(),
  };
};

// The entry point the bot uses at startup: picks the store from the
// environment and returns its auth state. MongoDB when SESSION_STORE is
// unset, the file store when SESSION_STORE=file.
const useSessionAuthState = async (options = {}) => {
  const store = createSessionStore(options);
  return store.useAuthState();
};

export {
  createSessionStore,
  useSessionAuthState,
  resolveSessionStoreName,
  resolveSessionStorePath,
  importSessionIdIfNeeded,
  useMongoAuthState,
  clearMongoAuthState,
  getMongoAuthStateStats,
};
