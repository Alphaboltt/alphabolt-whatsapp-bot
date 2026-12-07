// Owner-only guarded session restore (Stage 6).
// -restore <file> asks for confirmation first, so it can never fire by
// accident: the owner must then send "-restore yes" within 60 seconds
// ("-restore cancel" or "-restore no" stops it). The restore itself is
// guarded by utils/sessionRestore.js: it refuses unless the backup's
// recorded identity exactly matches the live session identity, inserts
// only documents that are absent from the live store, never overwrites
// anything, never touches the live creds, and verifies the live creds
// hash and document count afterwards. The identity check also runs
// before asking for confirmation, so a wrong-device backup is refused
// up front with a plain message instead of after a yes.
// A plain-message "yes"/"no" confirm handler is exported below and wired
// into core/events.js (same pattern as -logout); a bare "yes" reply from
// the owner confirms, "-restore yes" works too.
import path from "node:path";
import { fileURLToPath } from "node:url";
import mdClient from "../../db/client.js";
import { getAuthStateCollection } from "../../utils/sessionBackup.js";
import {
  getLiveIdentity,
  readBackupFile,
  restoreSessionBackup,
} from "../../utils/sessionRestore.js";
import { isOwnerJid } from "../../utils/roles.js";
import { wasSentByBot } from "../../core/socket.js";

const CONFIRM_WINDOW_MS = 60_000;

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// senderJid -> { filePath, backupIdentity, documentCount, expiresAt }.
// In-memory only: a restart cancels any pending restore, which is the
// safe default.
const pending = new Map();

const getPending = (senderJid) => {
  const entry = pending.get(senderJid);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    pending.delete(senderJid);
    return null;
  }
  return entry;
};

// Resolve the owner's argument to a backup file path. A bare filename is
// read from the repo root; an absolute path is used as given.
const resolveBackupPath = (arg) =>
  path.isAbsolute(arg) ? arg : path.join(repoRoot, arg);

const extractText = (msg) => {
  let m = msg.message || {};
  if (m.ephemeralMessage?.message) m = m.ephemeralMessage.message;
  return m.conversation || m.extendedTextMessage?.text || "";
};

// Shared restore path for the command and the plain-message confirm.
const doRestore = async (send, chatJid, entry) => {
  try {
    const result = await restoreSessionBackup({
      collection: getAuthStateCollection(mdClient),
      backupPath: entry.filePath,
    });
    await send(chatJid, { text: result.message });
    return result.ok;
  } catch (err) {
    await send(chatJid, { text: `Restore failed: ${err.message}` });
    return false;
  }
};

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, isOwner, senderJid } = msgInfoObj;
  // The owner bucket also admits moderators; restore is owner-only, so
  // enforce it here. isOwner is true only for MY_NUMBER / fromMe.
  if (!isOwner) {
    return sendMessageWTyping(from, { text: "Only the owner can restore the session." }, { quoted: msg });
  }
  const action = (args[0] || "").toLowerCase();
  const send = (jid, content) => sendMessageWTyping(jid, content, { quoted: msg });

  if (action === "yes") {
    const entry = getPending(senderJid);
    if (!entry) {
      return send(from, { text: "No restore is waiting for confirmation. Send -restore <file> first." });
    }
    pending.delete(senderJid);
    await doRestore(send, from, entry);
    return;
  }

  if (action === "cancel" || action === "no") {
    if (pending.delete(senderJid)) {
      return send(from, { text: "Restore cancelled." });
    }
    return send(from, { text: "No restore is waiting for confirmation." });
  }

  if (!args[0]) {
    return send(from, { text: "Usage: -restore <file>. Give the backup filename, for example authstate-backup-device3-1796599999999.json." });
  }

  if (getPending(senderJid)) {
    return send(from, {
      text: "A restore is already waiting for confirmation. Reply -restore yes within 60 seconds to run it, or -restore cancel to stop it.",
    });
  }

  const filePath = resolveBackupPath(args[0]);
  let backup;
  try {
    backup = await readBackupFile(filePath);
  } catch (err) {
    return send(from, { text: err.message });
  }
  // Identity check before asking: refuse a wrong-device backup now,
  // and show both identities so the owner can see why.
  let live;
  try {
    live = await getLiveIdentity(getAuthStateCollection(mdClient));
  } catch (err) {
    return send(from, { text: err.message });
  }
  if (backup.identity !== live.identity) {
    return send(from, {
      text:
        `Restore refused: the backup belongs to ${backup.identity} but the live session is ${live.identity}. ` +
        "Identities must match exactly. Nothing was written.",
    });
  }

  pending.set(senderJid, {
    filePath,
    backupIdentity: backup.identity,
    documentCount: backup.documentCount,
    expiresAt: Date.now() + CONFIRM_WINDOW_MS,
  });
  return send(from, {
    text:
      `Restore this backup into the live session?\n` +
      `File: ${path.basename(filePath)}\n` +
      `Identity: ${backup.identity}\n` +
      `Documents in backup: ${backup.documentCount}\n` +
      `Only documents missing from the live session will be added. Nothing already saved will be overwritten, and the live creds will never be touched.\n` +
      `Reply -restore yes within 60 seconds to confirm, or -restore cancel to stop.`,
  });
};

// Plain-message confirm handler, same pattern as -logout. Wire into
// core/events.js when the owner wants a bare "yes" reply to confirm.
// Returns true only when it consumed the message: a pending restore
// from this owner plus a "yes" or "no" reply. Every other message
// passes through untouched.
export const handleRestoreConfirm = async (sock, msg) => {
  try {
    const text = extractText(msg).trim().toLowerCase();
    if (text !== "yes" && text !== "no") return false;
    if (wasSentByBot(msg.key)) return false;
    const senderJid = msg.key?.participant || msg.key?.remoteJid;
    const altJid = msg.key?.participantAlt || msg.key?.remoteJidAlt;
    const fromOwner =
      msg.key?.fromMe === true || isOwnerJid(senderJid) || isOwnerJid(altJid);
    if (!fromOwner) return false;
    const entry = getPending(senderJid);
    if (!entry) return false;
    const chatJid = msg.key?.remoteJid;
    if (!chatJid) return false;
    if (text === "no") {
      pending.delete(senderJid);
      await sock.sendMessage(chatJid, { text: "Restore cancelled." }).catch(() => {});
      return true;
    }
    pending.delete(senderJid);
    await doRestore(
      (jid, content) => sock.sendMessage(jid, content).catch(() => {}),
      chatJid,
      entry,
    );
    return true;
  } catch (err) {
    console.error("[restore confirm]", err.message);
    return false;
  }
};

export default () => ({
  cmd: ["restore"],
  desc: "Restore a session backup into the live session. Asks first, reply -restore yes to confirm.",
  usage: "restore <file>",
  section: "owner",
  handler,
});
