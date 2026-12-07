// File-based WhatsApp session store (Stage 6).
//
// Same interface as the MongoDB store in core/auth.js:
//   useFileAuthState(dir) -> { state: { creds, keys: { get, set } }, saveCreds, cleanup }
// plus clearFileAuthState(dir) and getFileAuthStateStats(dir).
//
// Layout: one file per key inside one directory (default data/session/).
//   creds.json               Baileys creds (the login itself)
//   <key>.json               one file per signal key, e.g. pre-key-1.json,
//                            session-<id>.json, sender-key-<id>.json
// This matches the layout Baileys' own useMultiFileAuthState writes, so a
// session directory can be packed into a SESSION_ID with the same tooling.
//
// Why one file per key instead of one big JSON file:
//   - A write touches only the key that changed, not the whole session.
//   - A torn or corrupt file can only ever lose one key, never the login.
//   - A single signal key can be re-negotiated by WhatsApp; the creds
//     file is the only irreplaceable piece, and it gets its own file.
//
// Crash safety: every write goes to a temp file in the same directory,
// is fsynced, then renamed over the target. A rename is atomic on the
// filesystems this bot runs on, so the target file is always either the
// old complete value or the new complete value, never half a write. A
// crash mid-write leaves only a temp file behind; the next start deletes
// stale temp files and never reads them.
//
// Key names come from Baileys (letters, digits, dot, dash, underscore
// only). Anything else is refused loudly instead of ever touching a path
// outside the session directory.
//
// SESSION_ID import behaves exactly like the MongoDB store: when the
// directory has no creds yet and SESSION_ID is a valid ALPHABOLT~ bundle,
// the bundle is validated first and then written in. An existing session
// is never overwritten, and a bad bundle is refused with a log line.
//
// Nothing here logs, prints or keeps session material. A storage failure
// fails loudly (throws) instead of silently losing session data, except
// for one case: a corrupt non-creds key file is quarantined aside and
// treated as missing, because WhatsApp can re-negotiate that one key.
// A corrupt creds file is fatal and throws at startup.
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { BufferJSON, initAuthCreds, proto } from "baileys";
import { importSessionIdIfNeeded } from "./sessionStore.js";

const FLUSH_INTERVAL_MS = 5000; // non-critical flush, same as the MongoDB store
const MAX_BUFFER_SIZE = 500; // safety cap, same as the MongoDB store

const CRITICAL_PREFIXES = ["creds", "session", "pre-key", "sender-key"];
const isCritical = (key) => CRITICAL_PREFIXES.some((p) => key.startsWith(p));

// Key names are Baileys auth-state ids. Refuse anything that could escape
// the session directory (slashes, "..", empty names).
const SAFE_KEY = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const assertSafeKey = (key) => {
  if (typeof key !== "string" || !SAFE_KEY.test(key) || key === "." || key === "..") {
    throw new Error(`Refusing unsafe session key name: ${String(key)}`);
  }
};

const fileNameForKey = (key) => `${key}.json`;
const keyFromFileName = (name) => (name.endsWith(".json") ? name.slice(0, -".json".length) : null);
const isTempFile = (name) => name.startsWith(".") && name.includes(".tmp-");
const isQuarantineFile = (name) => name.includes(".corrupt-");

// Write contents to a temp file in the same directory, fsync it, then
// rename over the target. Exported for tests: the rename is the atomic
// step, so a crash before it leaves the old file untouched.
export const writeFileAtomic = async (dir, fileName, contents) => {
  assertSafeKey(fileName.replace(/\.json$/, ""));
  const tmpName = `.${fileName}.tmp-${process.pid}-${crypto.randomBytes(6).toString("hex")}`;
  const tmpPath = path.join(dir, tmpName);
  const targetPath = path.join(dir, fileName);
  await fs.writeFile(tmpPath, contents, "utf8");
  const handle = await fs.open(tmpPath, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
  await fs.rename(tmpPath, targetPath);
  // Persist the rename itself so a power cut cannot resurrect the old file.
  try {
    const dirHandle = await fs.open(dir, "r");
    try {
      await dirHandle.sync();
    } finally {
      await dirHandle.close();
    }
  } catch {
    // Directory fsync is not supported on every filesystem; the rename
    // already happened, so this is best-effort only.
  }
};

// Delete temp files left behind by a crashed write. They are never read.
const cleanTempFiles = async (dir) => {
  let names;
  try {
    names = await fs.readdir(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (isTempFile(name)) {
      await fs.rm(path.join(dir, name), { force: true }).catch(() => {});
    }
  }
};

const readKeyFile = async (dir, key) => {
  assertSafeKey(key);
  let raw;
  try {
    raw = await fs.readFile(path.join(dir, fileNameForKey(key)), "utf8");
  } catch (err) {
    if (err?.code === "ENOENT") return null;
    throw err;
  }
  try {
    return JSON.parse(raw, BufferJSON.reviver);
  } catch (err) {
    if (key === "creds") {
      // The login itself is irreplaceable. Never pretend it is missing.
      throw new Error(
        `Session creds file is corrupt and cannot be read (${err.message}). ` +
          `Restore from a backup, do not delete the file.`,
      );
    }
    // One signal key can be re-negotiated by WhatsApp. Quarantine the bad
    // bytes aside (never delete them) and treat the key as missing.
    const badName = `${fileNameForKey(key)}.corrupt-${Date.now()}`;
    await fs
      .rename(path.join(dir, fileNameForKey(key)), path.join(dir, badName))
      .catch(() => {});
    console.error(
      `Session key file ${fileNameForKey(key)} is corrupt; quarantined as ${badName} and treated as missing.`,
    );
    return null;
  }
};

const deleteKeyFile = async (dir, key) => {
  assertSafeKey(key);
  await fs.rm(path.join(dir, fileNameForKey(key)), { force: true });
};

const useFileAuthState = async (dir) => {
  const sessionDir = path.resolve(dir);
  await fs.mkdir(sessionDir, { recursive: true });
  await cleanTempFiles(sessionDir);

  await importSessionIdIfNeeded({
    hasCreds: async () => {
      try {
        await fs.access(path.join(sessionDir, "creds.json"));
        return true;
      } catch {
        return false;
      }
    },
    writeEntries: async (entries) => {
      for (const [key, value] of entries) {
        assertSafeKey(key);
        await writeFileAtomic(
          sessionDir,
          fileNameForKey(key),
          JSON.stringify(value, BufferJSON.replacer),
        );
      }
    },
  });

  // In-memory buffer for non-critical writes, same as the MongoDB store.
  const buffer = new Map();
  let flushTimer = null;

  const bufferWrite = (key, value) => {
    buffer.set(key, value);
    if (buffer.size >= MAX_BUFFER_SIZE) {
      flushBuffer().catch((err) => console.error("Session flush failed:", err.message));
    }
  };

  const flushBuffer = async () => {
    if (!buffer.size) return;
    const entries = [...buffer];
    buffer.clear();
    try {
      for (const [key, value] of entries) {
        await writeFileAtomic(
          sessionDir,
          fileNameForKey(key),
          JSON.stringify(value, BufferJSON.replacer),
        );
      }
    } catch (err) {
      // Put them back (unless newer values arrived meanwhile) so a failed
      // flush is never silent data loss.
      for (const [k, v] of entries) if (!buffer.has(k)) buffer.set(k, v);
      throw err;
    }
  };

  flushTimer = setInterval(() => {
    flushBuffer().catch((err) => console.error("Session flush failed:", err.message));
  }, FLUSH_INTERVAL_MS);

  const creds = (await readKeyFile(sessionDir, "creds")) || initAuthCreds();

  return {
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          const keys = ids.map((id) => `${type}-${id}`);
          const byKey = {};
          // Non-critical keys can still be waiting in the flush buffer: read
          // those first, else a get within 5s of a set returns stale data.
          const missing = [];
          for (const key of keys) {
            if (buffer.has(key)) byKey[key] = buffer.get(key);
            else missing.push(key);
          }
          for (const key of missing) {
            const value = await readKeyFile(sessionDir, key);
            if (value !== null) byKey[key] = value;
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
          for (const category in data) {
            for (const id in data[category]) {
              const value = data[category][id];
              const key = `${category}-${id}`;

              // Validate before anything else: a buffered write never
              // touches the disk, so the write path alone cannot catch a
              // bad name.
              assertSafeKey(key);
              // Baileys signals deletion (used pre-keys, dropped sessions,
              // ...) with null. Drop any pending buffered write first so it
              // cannot resurrect the key, then delete the file.
              if (value == null) {
                buffer.delete(key);
                await deleteKeyFile(sessionDir, key);
                continue;
              }

              if (isCritical(key)) {
                await writeFileAtomic(
                  sessionDir,
                  fileNameForKey(key),
                  JSON.stringify(value, BufferJSON.replacer),
                );
              } else {
                bufferWrite(key, value);
              }
            }
          }
        },
      },
    },

    saveCreds: async () => {
      await writeFileAtomic(
        sessionDir,
        "creds.json",
        JSON.stringify(creds, BufferJSON.replacer),
      );
    },

    // Cleanup function to prevent memory leaks on reconnection.
    cleanup: () => {
      if (flushTimer) {
        clearInterval(flushTimer);
        flushTimer = null;
      }
      // Flush remaining buffer before clearing.
      flushBuffer().catch((err) => console.error("Session flush failed:", err.message));
      buffer.clear();
      console.log("Auth state cleanup completed");
    },
  };
};

// Delete every live session file in the directory and return how many were
// removed. Temp files go too; quarantined corrupt files are left alone so
// the evidence of a bad write is not destroyed. The directory itself stays.
const clearFileAuthState = async (dir) => {
  const sessionDir = path.resolve(dir);
  let names;
  try {
    names = await fs.readdir(sessionDir);
  } catch (err) {
    if (err?.code === "ENOENT") return 0;
    throw err;
  }
  let removed = 0;
  for (const name of names) {
    if (isTempFile(name) || (!isQuarantineFile(name) && keyFromFileName(name) !== null)) {
      await fs.rm(path.join(sessionDir, name), { force: true });
      removed++;
    }
  }
  console.log(`Cleared ${removed} session files from ${sessionDir}`);
  return removed;
};

// Same shape as the MongoDB getAuthStateStats: total file count plus a
// count per key type (the part of the name before the first dash).
const getFileAuthStateStats = async (dir) => {
  const sessionDir = path.resolve(dir);
  let names;
  try {
    names = await fs.readdir(sessionDir);
  } catch (err) {
    if (err?.code === "ENOENT") return { total: 0, byType: {}, path: sessionDir };
    throw err;
  }
  const byType = {};
  let total = 0;
  for (const name of names) {
    const key = keyFromFileName(name);
    if (key === null || isTempFile(name) || isQuarantineFile(name)) continue;
    total++;
    const type = key.split("-")[0];
    byType[type] = (byType[type] || 0) + 1;
  }
  return { total, byType, path: sessionDir };
};

export { useFileAuthState, clearFileAuthState, getFileAuthStateStats };
