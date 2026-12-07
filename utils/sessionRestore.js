// Guarded session restore (Stage 6).
//
// Reads a session backup file (see utils/sessionBackup.js) and restores
// its documents into the live AuthState collection, but only when the
// backup's recorded identity EXACTLY matches the live session identity
// (plain string equality, no fuzzy match). This guard exists because on
// 2026-12-07 a restore was attempted from backups that belonged to
// different devices (device 1 and device 2 backups against a device 3
// live session); restoring another device's keys would have broken the
// live session.
//
// Safety rules:
// - Any mismatch or verification failure aborts BEFORE writing anything.
// - Only documents that are absent from the live store are inserted.
//   Existing documents are never overwritten.
// - The live creds document is NEVER written, even when it is absent
//   from the live store (a missing live creds means the live identity
//   could not be read, so the guard already refused).
// - The live creds are hashed before and after the restore, and the
//   document count is verified after. A changed creds hash is reported
//   as a failed verification in the result.
// - Legacy backup files (a bare array of documents, no metadata header)
//   are accepted only when their creds document carries an identity;
//   that identity is then guarded exactly like a header identity. A
//   legacy file with no readable creds identity is refused.
// - Nothing here logs, prints, or returns any key material. Only the
//   identity string, counts, and hashes ever leave this module.
import crypto from "node:crypto";
import fs from "node:fs/promises";
import { BufferJSON } from "baileys";
import { BACKUP_FORMAT, BACKUP_FORMAT_VERSION, getAuthStateCollection } from "./sessionBackup.js";

/** SHA-256 hex of a stored AuthState value string. */
export function hashValue(value) {
  return crypto.createHash("sha256").update(typeof value === "string" ? value : String(value)).digest("hex");
}

/**
 * Read and validate a backup file. Returns { identity, documentCount,
 * createdAt, storeType, formatVersion, documents }. Throws a
 * plain-English error when the file cannot be read, has no usable
 * identity, or its header disagrees with the creds document inside it.
 */
export async function readBackupFile(backupPath) {
  let raw;
  try {
    raw = await fs.readFile(backupPath, "utf8");
  } catch (err) {
    throw new Error(`Could not read the backup file ${backupPath}: ${err.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`The backup file ${backupPath} is not valid JSON. Restore refused.`);
  }

  let identity = null;
  let documents = null;
  let createdAt = null;
  let storeType = null;
  let formatVersion = null;

  if (Array.isArray(parsed)) {
    // Legacy backup: a bare array of documents, no metadata header.
    documents = parsed;
  } else if (parsed && typeof parsed === "object") {
    if (parsed.format && parsed.format !== BACKUP_FORMAT) {
      throw new Error(
        `The backup file ${backupPath} is not a session backup (format ${parsed.format}). Restore refused.`,
      );
    }
    if (parsed.formatVersion != null && parsed.formatVersion !== BACKUP_FORMAT_VERSION) {
      throw new Error(
        `The backup file ${backupPath} uses format version ${parsed.formatVersion}, this tool reads version ${BACKUP_FORMAT_VERSION}. Restore refused.`,
      );
    }
    if (!Array.isArray(parsed.documents)) {
      throw new Error(`The backup file ${backupPath} has no documents list. Restore refused.`);
    }
    identity = typeof parsed.identity === "string" && parsed.identity ? parsed.identity : null;
    documents = parsed.documents;
    createdAt = parsed.createdAt || null;
    storeType = parsed.storeType || null;
    formatVersion = parsed.formatVersion ?? null;
  } else {
    throw new Error(`The backup file ${backupPath} is not a session backup. Restore refused.`);
  }

  // The identity recorded in the file, or derived from the creds document
  // inside it when there is no header (legacy files). A header that
  // disagrees with its own creds document means the file is inconsistent.
  let credsIdentity = null;
  const credsDoc = documents.find((d) => d && d._id === "creds");
  if (credsDoc && typeof credsDoc.value === "string") {
    try {
      const creds = JSON.parse(credsDoc.value, BufferJSON.reviver);
      if (typeof creds?.me?.id === "string" && creds.me.id) credsIdentity = creds.me.id;
    } catch {}
  }
  if (!identity) identity = credsIdentity;
  if (!identity) {
    throw new Error(
      `The backup file ${backupPath} has no session identity recorded, so it cannot be checked against the live session. Restore refused.`,
    );
  }
  if (credsIdentity && credsIdentity !== identity) {
    throw new Error(
      `The backup file ${backupPath} is inconsistent: its recorded identity (${identity}) does not match the identity in its creds (${credsIdentity}). Restore refused.`,
    );
  }

  return { identity, documentCount: documents.length, createdAt, storeType, formatVersion, documents };
}

/**
 * Read the live session identity from the creds document in the given
 * collection. Returns { identity, credsValue }. Throws a plain-English
 * error when the live creds cannot be read: without a live identity
 * there is nothing to match a backup against.
 */
export async function getLiveIdentity(collection) {
  const credsDoc = await collection.findOne({ _id: "creds" });
  if (!credsDoc?.value) {
    throw new Error(
      "The live session has no saved creds, so its identity cannot be read. Restore refused.",
    );
  }
  let creds;
  try {
    creds = JSON.parse(credsDoc.value, BufferJSON.reviver);
  } catch {
    throw new Error(
      "The live session creds could not be read, so its identity cannot be checked. Restore refused.",
    );
  }
  const identity = creds?.me?.id;
  if (typeof identity !== "string" || !identity.trim()) {
    throw new Error("The live session has no account identity. Restore refused.");
  }
  return { identity, credsValue: credsDoc.value };
}

/**
 * Restore a backup file into the live AuthState collection.
 *
 * Options: { collection, backupPath }.
 * - collection defaults to the live AuthState collection.
 *
 * Throws a plain-English error (and writes nothing) when the backup
 * cannot be read, has no identity, or its identity does not exactly
 * match the live session identity.
 *
 * On success returns a result object:
 *   { ok, identity, insertedCount, skippedCount, totalInBackup,
 *     liveTotalAfter, credsHashBefore, credsHashAfter, credsUnchanged,
 *     message }
 * ok is false only when the post-restore verification failed (the live
 * creds changed during the restore). The message is plain English and
 * safe to show to the owner.
 */
export async function restoreSessionBackup({ collection, backupPath } = {}) {
  if (!backupPath) throw new Error("No backup file was given. Restore refused.");
  const coll = collection || getAuthStateCollection();
  const backup = await readBackupFile(backupPath);

  // Guard first, before any write: the backup must belong to this exact
  // live session. Compare strings, no fuzzy match.
  const live = await getLiveIdentity(coll);
  if (backup.identity !== live.identity) {
    throw new Error(
      `Restore refused: the backup belongs to ${backup.identity} but the live session is ${live.identity}. Identities must match exactly. Nothing was written.`,
    );
  }
  const credsHashBefore = hashValue(live.credsValue);

  const existing = await coll.find({}, { projection: { _id: 1 } }).toArray();
  const existingIds = new Set(existing.map((d) => d._id));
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

  if (toInsert.length > 0) {
    await coll.bulkWrite(
      toInsert.map((doc) => ({ insertOne: { document: doc } })),
      { ordered: false },
    );
  }

  // Verify: the live creds must be byte-identical to before, and count
  // the live documents after the restore.
  const afterCreds = await coll.findOne({ _id: "creds" });
  const credsHashAfter = afterCreds?.value ? hashValue(afterCreds.value) : null;
  const credsUnchanged = credsHashAfter === credsHashBefore;
  const liveTotalAfter = await coll.countDocuments();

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
