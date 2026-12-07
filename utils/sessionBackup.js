// Session backup (Stage 6).
//
// Dumps the WhatsApp AuthState collection (the Baileys session: creds plus
// signal keys) to a gitignored JSON file in the repo root, with a metadata
// header recorded IN the file so a backup can always be traced back to the
// device it came from:
//
//   {
//     "format": "alphabolt-authstate-backup",
//     "formatVersion": 1,
//     "identity": "15519003377:3@s.whatsapp.net",
//     "deviceNumber": 3,
//     "documentCount": 1234,
//     "createdAt": "2026-12-07T19:00:00.000Z",
//     "storeType": "mongodb",
//     "documents": [ { "_id": "creds", "value": "..." }, ... ]
//   }
//
// Rules, learned from the 2026-12-07 Stage 3 wipe (a test deleted ~10,020
// AuthState docs, and every backup on disk turned out to be the wrong
// device):
// - The backup REFUSES to write when the session identity cannot be read
//   from the creds document. A backup without a known identity is worse
//   than no backup: it invites restoring the wrong device's keys.
// - Rotation keeps the newest 5 backups and deletes older ones, but NEVER
//   deletes the only backup for a device identity.
// - Rotation only manages files in the new format
//   (authstate-backup-device<N>-<timestamp>.json). Older backup files on
//   disk are left alone: they predate the metadata header and may be the
//   only copy of another device's session.
// - Nothing here logs, prints, or returns any key material. Only the
//   filename, the identity string, and the document count ever leave this
//   module. Backup files are gitignored (authstate-backup*.json): never
//   publish them, never commit them.
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BufferJSON } from "baileys";
import mdClient from "../db/client.js";

export const BACKUP_FORMAT = "alphabolt-authstate-backup";
export const BACKUP_FORMAT_VERSION = 1;
export const MAX_BACKUPS = 5;

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const BACKUP_FILE_RE = /^authstate-backup-device(\d+)-(\d+)\.json$/;

/** The live AuthState collection, through the shared db client. */
export function getAuthStateCollection(client = mdClient) {
  return client.db("MyBotDataDB").collection("AuthState");
}

/**
 * Read the device identity (creds.me.id, e.g. "15519003377:3@s.whatsapp.net")
 * from AuthState documents. Throws a plain-English error when the identity
 * cannot be read: no creds document, an unreadable creds value, or no
 * me.id inside it. Callers must refuse to back up in that case.
 */
export function extractIdentityFromDocs(docs) {
  const credsDoc = (docs || []).find((d) => d && d._id === "creds");
  if (!credsDoc?.value) {
    throw new Error(
      "Cannot back up the session: no saved creds were found, so the session identity is unknown.",
    );
  }
  let creds;
  try {
    creds = JSON.parse(credsDoc.value, BufferJSON.reviver);
  } catch {
    throw new Error(
      "Cannot back up the session: the saved creds could not be read, so the session identity is unknown.",
    );
  }
  const identity = creds?.me?.id;
  if (typeof identity !== "string" || !identity.trim()) {
    throw new Error(
      "Cannot back up the session: the saved creds have no account identity.",
    );
  }
  return identity;
}

/**
 * The device number inside a Baileys identity ("15519003377:3@s.whatsapp.net"
 * is device 3). Throws when the identity does not carry a device number.
 */
export function deviceNumberFromIdentity(identity) {
  const match = /:(\d+)@/.exec(identity || "");
  if (!match) {
    throw new Error(
      `Cannot back up the session: no device number could be read from the session identity (${identity}).`,
    );
  }
  return Number(match[1]);
}

export function buildBackupFileName(identity, now = Date.now()) {
  return `authstate-backup-device${deviceNumberFromIdentity(identity)}-${now}.json`;
}

/**
 * Read the identity recorded in a new-format backup file's header.
 * Returns null when the file is not a new-format backup or its header
 * cannot be read (legacy array backups have no header).
 */
async function readBackupIdentity(filePath) {
  try {
    const parsed = JSON.parse(await fs.readFile(filePath, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      if (typeof parsed.identity === "string" && parsed.identity) return parsed.identity;
      if (typeof parsed.deviceNumber === "number") return `device${parsed.deviceNumber}`;
    }
  } catch {}
  return null;
}

/**
 * Delete older backups, keeping the newest `keepCount` files. A file is
 * only deleted when another backup for the same device identity remains,
 * so the only backup for a device is never deleted. Returns the filenames
 * that were deleted. A rotation failure never fails the backup itself:
 * it is reported on the console and the backup just made is kept.
 */
export async function rotateBackups(backupDir, keepCount = MAX_BACKUPS) {
  let entries;
  try {
    entries = await fs.readdir(backupDir);
  } catch {
    return [];
  }
  const backups = entries
    .map((name) => {
      const match = BACKUP_FILE_RE.exec(name);
      return match ? { name, deviceNumber: Number(match[1]), timestamp: Number(match[2]) } : null;
    })
    .filter(Boolean)
    .sort((a, b) => b.timestamp - a.timestamp);
  if (backups.length <= keepCount) return [];

  const kept = backups.slice(0, keepCount);
  const candidates = backups.slice(keepCount);
  // Identities already covered by a kept backup are safe to prune.
  const covered = new Set();
  for (const file of kept) {
    covered.add((await readBackupIdentity(path.join(backupDir, file.name))) || `device${file.deviceNumber}`);
  }
  const deleted = [];
  // Walk candidates newest-first: the first candidate for an uncovered
  // identity is kept as that identity's sole survivor; older ones for a
  // covered identity are deleted.
  for (const file of candidates) {
    const identity =
      (await readBackupIdentity(path.join(backupDir, file.name))) || `device${file.deviceNumber}`;
    if (covered.has(identity)) {
      try {
        await fs.unlink(path.join(backupDir, file.name));
        deleted.push(file.name);
      } catch (err) {
        console.error(`[sessionBackup] Could not delete old backup ${file.name}: ${err.message}`);
      }
    } else {
      covered.add(identity);
    }
  }
  return deleted;
}

/**
 * Dump the AuthState collection to a new backup file and rotate older
 * backups. Reads only: the collection is never written to here.
 *
 * Options: { collection, backupDir, keepCount, now }.
 * - collection defaults to the live AuthState collection.
 * - backupDir defaults to the repo root.
 * - now defaults to Date.now() (injectable for tests).
 *
 * Returns { fileName, filePath, identity, documentCount, createdAt,
 * deleted } on success. Throws a plain-English error when the identity
 * cannot be read or the file cannot be written.
 */
export async function createSessionBackup({
  collection,
  backupDir = repoRoot,
  keepCount = MAX_BACKUPS,
  now = Date.now(),
} = {}) {
  const coll = collection || getAuthStateCollection();
  const docs = await coll.find({}).toArray();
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
    storeType: "mongodb",
    documents: docs
      .filter((d) => d && typeof d._id === "string" && typeof d.value === "string")
      .map((d) => ({ _id: d._id, value: d.value })),
  };
  const filePath = path.join(backupDir, fileName);
  try {
    await fs.writeFile(filePath, JSON.stringify(payload), "utf8");
  } catch (err) {
    throw new Error(`Could not save the session backup to ${fileName}: ${err.message}`);
  }
  let deleted = [];
  try {
    deleted = await rotateBackups(backupDir, keepCount);
  } catch (err) {
    console.error(`[sessionBackup] Rotation failed, backup kept: ${err.message}`);
  }
  return { fileName, filePath, identity, documentCount: docs.length, createdAt, deleted };
}
