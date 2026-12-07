// Owner-only WhatsApp logout (Stage 3).
// -logout asks for confirmation first, so it can never fire by accident:
// the owner must then reply "yes" (plain message) or send "-logout yes"
// within 60 seconds. "-logout cancel" (or replying "no") cancels.
// On confirm the bot logs out of WhatsApp and the saved AuthState session
// is cleared, so a fresh pairing is needed before it can connect again.
// Only the AuthState collection is wiped: groups, scores, settings, logs
// and every other collection are untouched. The dashboard logout button
// (Health page, Connection Management) runs the same wipe through
// POST /api/admin/logout-bot.
import { clearMongoDBAuthState } from "../../core/auth.js";
import { setSock } from "../../core/socketRef.js";
import { wasSentByBot } from "../../core/socket.js";
import { isOwnerJid } from "../../utils/roles.js";

const CONFIRM_WINDOW_MS = 60_000;

// senderJid -> { expiresAt }. In-memory only: a restart cancels any
// pending logout, which is the safe default.
const pending = new Map();

const extractText = (msg) => {
  let m = msg.message || {};
  if (m.ephemeralMessage?.message) m = m.ephemeralMessage.message;
  return m.conversation || m.extendedTextMessage?.text || "";
};

const getPending = (senderJid) => {
  const entry = pending.get(senderJid);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    pending.delete(senderJid);
    return null;
  }
  return entry;
};

// Shared logout path for the command and the plain-message confirm.
// The farewell message goes out BEFORE sock.logout(), because the socket
// is dead after logout and cannot send anything afterwards.
const doLogout = async (sock, chatJid) => {
  if (!sock?.authState?.creds?.registered) {
    await sock
      .sendMessage(chatJid, {
        text: "The bot is not logged in to WhatsApp, so there is nothing to log out from.",
      })
      .catch(() => {});
    return false;
  }
  try {
    await sock.sendMessage(chatJid, {
      text: "Logging out of WhatsApp now. The saved session will be cleared, so the bot will need a fresh pairing before it can connect again.",
    });
    await sock.logout("Owner logout via -logout command");
    // Baileys logout() only tells WhatsApp to drop this device; it does
    // not delete the creds from the database. Clear AuthState so the next
    // boot cannot try the dead session and instead offers a fresh pairing.
    const deleted = await clearMongoDBAuthState();
    setSock(null);
    // The dead socket object is still referenced by app.locals.sock until
    // a reconnect replaces it. Mark it logged out so /api/status reads the
    // truth (disconnected, not registered) in the meantime.
    try {
      sock.user = undefined;
      if (sock.authState?.creds) sock.authState.creds.registered = false;
    } catch {}
    console.log(`👋 Owner logged the bot out of WhatsApp (cleared ${deleted} auth records).`);
    return true;
  } catch (err) {
    console.error("[logout] failed:", err.message);
    await sock
      .sendMessage(chatJid, { text: "Logout failed: " + err.message })
      .catch(() => {});
    return false;
  }
};

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, isOwner, senderJid } = msgInfoObj;
  // The owner bucket also admits moderators; logout is owner-only, so
  // enforce it here. isOwner is true only for MY_NUMBER / fromMe.
  if (!isOwner) {
    return sendMessageWTyping(
      from,
      { text: "Only the owner can log the bot out of WhatsApp." },
      { quoted: msg },
    );
  }
  const action = (args[0] || "").toLowerCase();

  if (action === "yes") {
    if (!getPending(senderJid)) {
      return sendMessageWTyping(
        from,
        { text: "No logout is waiting for confirmation. Send -logout first." },
        { quoted: msg },
      );
    }
    pending.delete(senderJid);
    await doLogout(sock, from);
    return;
  }

  if (action === "cancel" || action === "no") {
    if (pending.delete(senderJid)) {
      return sendMessageWTyping(from, { text: "Logout cancelled." }, { quoted: msg });
    }
    return sendMessageWTyping(
      from,
      { text: "No logout is waiting for confirmation." },
      { quoted: msg },
    );
  }

  if (action) {
    return sendMessageWTyping(
      from,
      { text: "Usage: -logout, then reply yes within 60 seconds. -logout cancel stops it." },
      { quoted: msg },
    );
  }

  if (getPending(senderJid)) {
    return sendMessageWTyping(
      from,
      {
        text: "A logout is already waiting for confirmation. Reply yes within 60 seconds to log out, or reply no to cancel.",
      },
      { quoted: msg },
    );
  }
  pending.set(senderJid, { expiresAt: Date.now() + CONFIRM_WINDOW_MS });
  return sendMessageWTyping(
    from,
    {
      text: "Are you sure you want to log the bot out of WhatsApp? The saved session will be cleared and the bot will need a fresh pairing before it can connect again. Reply yes within 60 seconds to confirm, or reply no to cancel.",
    },
    { quoted: msg },
  );
};

// Plain-message confirm handler, wired into core/events.js like the game
// answer handlers. Returns true only when it consumed the message: a
// pending logout from this owner plus a "yes" or "no" reply. Every other
// message (including "yes" with nothing pending) passes through untouched.
export const handleLogoutConfirm = async (sock, msg) => {
  try {
    const text = extractText(msg).trim().toLowerCase();
    if (text !== "yes" && text !== "no") return false;
    // The bot's own sent messages must never confirm a logout. Owner
    // messages sent from their phone are fromMe but not in the cache.
    if (wasSentByBot(msg.key)) return false;
    const senderJid = msg.key?.participant || msg.key?.remoteJid;
    const altJid = msg.key?.participantAlt || msg.key?.remoteJidAlt;
    const fromOwner =
      msg.key?.fromMe === true || isOwnerJid(senderJid) || isOwnerJid(altJid);
    if (!fromOwner) return false;
    if (!getPending(senderJid)) return false;
    const chatJid = msg.key?.remoteJid;
    if (!chatJid) return false;
    if (text === "no") {
      pending.delete(senderJid);
      await sock.sendMessage(chatJid, { text: "Logout cancelled." }).catch(() => {});
      return true;
    }
    pending.delete(senderJid);
    await doLogout(sock, chatJid);
    return true;
  } catch (err) {
    console.error("[logout confirm]", err.message);
    return false;
  }
};

export default () => ({
  cmd: ["logout"],
  desc: "Log the bot out of WhatsApp and clear the saved session. Asks first, reply yes to confirm.",
  usage: "logout",
  handler,
});
