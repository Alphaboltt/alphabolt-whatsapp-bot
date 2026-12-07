// File-store session backups and backup listing (Stage 8).
//
// The Stage 6 backup/restore tools (utils/sessionBackup.js and
// utils/sessionRestore.js) only know the MongoDB AuthState collection.
// This module adds the two pieces the dashboard Session panel needs
// that work whatever the configured store is:
//
//   listSessionBackups(backupDir)
//     Lists the backup files on disk with metadata only (file name,
//     identity, document count, created date). Never returns document
//     contents. Reads both formats: new-format files with a metadata
//     header, and legacy bare-array backups (identity read from the
//     creds document inside).
//
//   createFileSessionBackup({ sessionDir, backupDir, now })
//     Backs up a file-store session directory (data/session by default)
//     into the same backup format the MongoDB tool writes, with
//     storeType "file". Same rules as the CLI tool: refuses when the
//     session identity cannot be read from creds.json, and rotates
//     older backups the same way.
//
//   restoreFileSessionBackup({ sessionDir, backupPath })
//     Guarded restore into a file-store session directory. Same rules
//     as utils/sessionRestore.js: the backup identity must exactly
//     match the live identity, only files that are absent are written,
//     creds.json is never touched, and the creds hash is verified
//     before and after.
//
// Nothing here logs, prints, or returns any key material. Only file
// names, the identity string, counts, and hashes ever leave this
// module. Backup files are gitignored (authstate-backup*.json): never
// publish them, never commit them.
import fs from "node:fs/promises";
import path from "node:path";
import { BufferJSON } from "baileys";
import { writeFileAtomic } from "./fileSessionStore.js";
import {
  BACKUP_FORMAT,
  BACKUP_FORMAT_VERSION,
  MAX_BACKUPS,
  buildBackupFileName,
  deviceNumberFromIdentity,
  extractIdentityFromDocs,
  rotateBackups,
} from "./sessionBackup.js";
import { hashValue, readBackupFile } from "./sessionRestore.js";

const BACKUP_FILE_RE = /^authstate-backup.*\.json$/;
const TEMP_FILE_RE = /^\..*\.tmp-/;
const CORRUPT_FILE_RE = /\.corrupt-\d+$/;

// A session key file is "<key>.json" where the key is a Baileys auth-state
// id. Temp files from an interrupted write and quarantined corrupt files
// are never session keys.
const keyFromFileName = (name) => {
  if (!name.endsWith(".json")) return null;
  if (TEMP_FILE_RE.test(name) || CORRUPT_FILE_RE.test(name)) return null;
  return name.slice(0, -".json".length);
};

const readDirNames = async (dir) => {
  try {
    return await fs.readdir(dir);
  } catch (err) {
    if (err?.code === "ENOENT") return [];
    throw err;
  }
};

// Read every live session key file in a file-store session directory as
// AuthState documents ({ _id, value }), where value is the raw file text.
// The file text is already the JSON string Baileys wrote (BufferJSON
// encoding), which is exactly the shape the MongoDB collection stores.
export async function readSessionDirDocs(sessionDir) {
  const dir = path.resolve(sessionDir);
  const names = await readDirNames(dir);
  const docs = [];
  for (const name of names) {
    const key = keyFromFileName(name);
    if (key === null) continue;
    const value = await fs.readFile(path.join(dir, name), "utf8");
    docs.push({ _id: key, value });
  }
  return docs;
}

// Read the live session identity from a file-store session directory.
// Returns { identity, credsValue }. Throws a plain-English error when
// creds.json is missing or unreadable: without a live identity there is
// nothing to match a backup against.
export async function readLiveFileIdentity(sessionDir) {
  const dir = path.resolve(sessionDir);
  let raw;
  try {
    raw = await fs.readFile(path.join(dir, "creds.json"), "utf8");
  } catch (err) {
    if (err?.code === "ENOENT") {
      throw new Error(
        "The live session has no saved creds, so its identity cannot be read. Restore refused.",
      );
    }
    throw new Error(`The live session creds could not be read: ${err.message}`);
  }
  let creds;
  try {
    creds = JSON.parse(raw, BufferJSON.reviver);
  } catch {
    throw new Error(
      "The live session creds could not be read, so its identity cannot be checked. Restore refused.",
    );
  }
  const identity = creds?.me?.id;
  if (typeof identity !== "string" || !identity.trim()) {
    throw new Error("The live session has no account identity. Restore refused.");
  }
  return { identity, credsValue: raw };
}

// List the session backup files in a directory, metadata only.
// Returns newest first: { fileName, identity, documentCount, createdAt,
// storeType, format }. identity is null and documentCount is null when a
// file cannot be read or has no usable identity; the file is still listed
// so the owner can see it is there. Document contents are never returned.
export async function listSessionBackups(backupDir) {
  const dir = path.resolve(backupDir);
  const names = await readDirNames(dir);
  const listed = [];
  for (const name of names) {
    if (!BACKUP_FILE_RE.test(name)) continue;
    const filePath = path.join(dir, name);
    let createdAt = null;
    try {
      createdAt = (await fs.stat(filePath)).mtime.toISOString();
    } catch {}
    let entry = {
      fileName: name,
      identity: null,
      documentCount: null,
      createdAt,
      storeType: null,
      format: null,
    };
    try {
      const parsed = JSON.parse(await fs.readFile(filePath, "utf8"));
      if (Array.isArray(parsed)) {
        // Legacy backup: a bare array of documents, no metadata header.
        entry.format = "legacy";
        entry.documentCount = parsed.length;
        try {
          entry.identity = extractIdentityFromDocs(parsed);
        } catch {
          entry.identity = null;
        }
      } else if (parsed && typeof parsed === "object") {
        entry.format = parsed.format || null;
        entry.identity =
          typeof parsed.identity === "string" && parsed.identity ? parsed.identity : null;
        entry.documentCount =
          typeof parsed.documentCount === "number" ? parsed.documentCount : null;
        entry.createdAt = parsed.createdAt || entry.createdAt;
        entry.storeType = parsed.storeType || null;
        if (!entry.identity && Array.isArray(parsed.documents)) {
          try {
            entry.identity = extractIdentityFromDocs(parsed.documents);
          } catch {
            entry.identity = null;
          }
        }
      }
    } catch {
      entry.format = "unreadable";
    }
    listed.push(entry);
  }
  listed.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  return listed;
}

// Back up a file-store session directory to a new backup file, same
// format and rules as createSessionBackup in utils/sessionBackup.js.
// Options: { sessionDir, backupDir, now }.
// Returns { fileName, filePath, identity, documentCount, createdAt,
// deleted } on success. Throws a plain-English error when the identity
// cannot be read or the file cannot be written.
export async function createFileSessionBackup({ sessionDir, backupDir, now = Date.now() } = {}) {
  if (!sessionDir) throw new Error("No session directory was given. Backup refused.");
  const docs = await readSessionDirDocs(sessionDir);
  const identity = extractIdentityFromDocs(docs);
  const fileName = buildBackupFileName(identity, now);
  const createdAt = new Date(now).toISOString();
  const payload = {
    format: BACKUP_FORMAT,
    formatVersion: BACKUP_FORMAT_VERSION,
    identity,
    deviceNumber: deviceNumberFromIdentity(identity),
    documentCount: docs.length,
    createdAt,
    storeType: "file",
    documents: docs
      .filter((d) => d && typeof d._id === "string" && typeof d.value === "string")
      .map((d) => ({ _id: d._id, value: d.value })),
  };
  const filePath = path.join(path.resolve(backupDir), fileName);
  try {
    await fs.writeFile(filePath, JSON.stringify(payload), "utf8");
  } catch (err) {
    throw new Error(`Could not save the session backup to ${fileName}: ${err.message}`);
  }
  let deleted = [];
  try {
    deleted = await rotateBackups(path.resolve(backupDir), MAX_BACKUPS);
  } catch (err) {
    console.error(`[sessionBackup] Rotation failed, backup kept: ${err.message}`);
  }
  return { fileName, filePath, identity, documentCount: docs.length, createdAt, deleted };
}

// Restore a backup file into a file-store session directory.
//
// Same safety rules as restoreSessionBackup in utils/sessionRestore.js:
// the backup identity must exactly match the live identity, only files
// that are absent are written, creds.json is never written, and the
// live creds hash is verified before and after. Any mismatch or
// verification failure aborts before writing anything.
//
// Options: { sessionDir, backupPath }.
// On success returns the same result shape as restoreSessionBackup:
//   { ok, identity, insertedCount, skippedCount, totalInBackup,
//     liveTotalAfter, credsHashBefore, credsHashAfter, credsUnchanged,
//     message }
export async function restoreFileSessionBackup({ sessionDir, backupPath } = {}) {
  if (!sessionDir) throw new Error("No session directory was given. Restore refused.");
  if (!backupPath) throw new Error("No backup file was given. Restore refused.");
  const dir = path.resolve(sessionDir);
  const backup = await readBackupFile(backupPath);

  // Guard first, before any write: the backup must belong to this exact
  // live session. Compare strings, no fuzzy match.
  const live = await readLiveFileIdentity(dir);
  if (backup.identity !== live.identity) {
    throw new Error(
      `Restore refused: the backup belongs to ${backup.identity} but the live session is ${live.identity}. Identities must match exactly. Nothing was written.`,
    );
  }
  const credsHashBefore = hashValue(live.credsValue);

  const existingNames = await readDirNames(dir);
  const existingIds = new Set(
    existingNames.map((n) => keyFromFileName(n)).filter((k) => k !== null),
  );
  const toInsert = [];
  let skippedCount = 0;
  for (const doc of backup.documents) {
    if (!doc || typeof doc._id !== "string" || typeof doc.value !== "string") {
      skippedCount += 1;
      continue;
    }
    // The live creds are never touched, even if the backup's creds differ.
    if (doc._id === "creds") {
      skippedCount += 1;
      continue;
    }
    if (existingIds.has(doc._id)) {
      skippedCount += 1;
      continue;
    }
    toInsert.push({ _id: doc._id, value: doc.value });
  }

  for (const doc of toInsert) {
    await writeFileAtomic(dir, `${doc._id}.json`, doc.value);
  }

  // Verify: the live creds must be byte-identical to before, and count
  // the live files after the restore.
  const after = await readLiveFileIdentity(dir);
  const credsHashAfter = hashValue(after.credsValue);
  const credsUnchanged = credsHashAfter === credsHashBefore;
  const liveTotalAfter = (await readSessionDirDocs(dir)).length;

  const message = credsUnchanged
    ? `Restore done for ${backup.identity}. ${toInsert.length} missing documents were added, ${skippedCount} were skipped because they already exist or are the live creds. The live session now has ${liveTotalAfter} documents. The live creds are unchanged.`
    : `Restore added ${toInsert.length} documents for ${backup.identity}, but the live creds changed during the restore, so the verification failed. The live session now has ${liveTotalAfter} documents. Check the session before doing anything else.`;

  return {
    ok: credsUnchanged,
    identity: backup.identity,
    insertedCount: toInsert.length,
    skippedCount,
    totalInBackup: backup.documents.length,
    liveTotalAfter,
    credsHashBefore,
    credsHashAfter,
    credsUnchanged,
    message,
  };
}
