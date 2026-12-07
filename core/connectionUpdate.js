import { DisconnectReason } from "baileys";
import { escapeHtml } from "../notify/telegram.js";
import notifyOwner from "../notify/owner.js";
import { maybeStartAlwaysOnline, stopAlwaysOnline } from "../features/automation.js";

// Plain-English close reasons. Every entry says what happened and what the
// owner should do next. The owner message shows this text, never a bare code.
const CLOSE_MESSAGES = {
  [DisconnectReason.loggedOut]:
    "WhatsApp logged this device out. Pair again from the dashboard (Reconnect, then a code or QR) to connect.",
  [DisconnectReason.forbidden]:
    "WhatsApp refused this connection. Check the number and account, then clear auth on the dashboard and pair again.",
  [DisconnectReason.badSession]:
    "The saved session data is corrupt and cannot be fixed by reconnecting. Clear auth on the dashboard, then pair again.",
  [DisconnectReason.multideviceMismatch]:
    "WhatsApp rejected this device setup. Clear auth on the dashboard, then pair again.",
  [DisconnectReason.connectionReplaced]:
    "Another device took over this WhatsApp session. If that was you, reconnect from the dashboard. If not, check Linked Devices on the phone and re-pair.",
  [DisconnectReason.timedOut]:
    "WhatsApp took too long to respond. Trying to reconnect.",
  [DisconnectReason.connectionLost]:
    "The connection to WhatsApp was lost. Trying to reconnect.",
  [DisconnectReason.connectionClosed]:
    "The connection to WhatsApp closed. Trying to reconnect.",
  [DisconnectReason.restartRequired]:
    "WhatsApp asked for a fresh connection. Trying to reconnect.",
  [DisconnectReason.unavailableService]:
    "WhatsApp is temporarily unavailable. Trying to reconnect.",
};

// Codes reconnecting can never fix. For these the bot stays down and tells
// the owner exactly what to do, instead of looping forever.
const FATAL_CODES = new Set([
  DisconnectReason.loggedOut,
  DisconnectReason.forbidden,
  DisconnectReason.badSession,
  DisconnectReason.multideviceMismatch,
  DisconnectReason.connectionReplaced,
]);

// 405 is not a DisconnectReason value; WhatsApp uses it when it rejects the
// app version. A reconnect fetches the current version, so it is transient.
const TRANSIENT_MESSAGE =
  "WhatsApp rejected this connection because the app version is out of date. Trying to reconnect with the current version.";

const getConnectionUpdate = async (startSock, events, sock) => {
  const update = events;
  const { connection, lastDisconnect, qr } = update;

  if (!connection && !qr) return; // skip empty updates

  if (connection === "close") {
    const error = lastDisconnect?.error;
    const statusCode = error?.output?.statusCode;
    const errorMessage = error?.message || "";

    // Stage 5 automation: the always-online timer stops on disconnect,
    // so a reconnect can never leave a stale timer running.
    try {
      stopAlwaysOnline();
    } catch {}
    console.log("Connection closed. Reason:", statusCode);
    console.log("Error details:", errorMessage);

    // The old socket object keeps its .user until a new socket replaces
    // it, which made /api/status report connected on a dead socket.
    // Clear it here so status reads the truth until reconnect.
    try {
      if (sock) sock.user = undefined;
    } catch {}

    // "conflict" in the message means another session replaced this one.
    // Treat it like 440 connectionReplaced: never reconnect into a fight
    // over the session; the owner decides from the dashboard.
    const isConflict =
      statusCode === DisconnectReason.loggedOut &&
      errorMessage.toLowerCase().includes("conflict");

    const fatal =
      FATAL_CODES.has(statusCode) || isConflict;
    const reason =
      statusCode === 405
        ? TRANSIENT_MESSAGE
        : CLOSE_MESSAGES[statusCode] ||
          (statusCode == null
            ? "WhatsApp closed the connection for an unknown reason. Trying to reconnect."
            : `WhatsApp closed the connection (code ${statusCode}). Trying to reconnect.`);

    if (fatal) {
      console.log("❌ Connection will not auto-reconnect:", reason);
      notifyOwner(
        null,
        `🚨 <b>Bot Disconnected</b>\n` +
          `━━━━━━━━━━━━━━\n` +
          `⚠️ ${escapeHtml(reason)}`,
      );
      return;
    }

    console.log(`🔄 Reconnecting... Reason: ${reason}`);
    notifyOwner(
      null,
      `🔄 <b>Bot Disconnected</b>\n` +
        `━━━━━━━━━━━━━━\n` +
        `📋 <b>Reason:</b> ${escapeHtml(reason)}\n` +
        `⏳ Trying to reconnect...`,
    );
    setTimeout(() => {
      startSock("reconnect");
    }, 5000);
  } else if (connection === "connecting") {
    console.log("🔗 Connecting to WhatsApp...");
  } else if (connection === "open") {
    console.log("✅ Successfully connected to WhatsApp!");
    console.log("📱 Ready to receive and process messages");
    // Stage 5 automation: when the always-online switch is ON, mark the
    // bot available now and every 30 seconds (one timer, started once).
    try {
      await maybeStartAlwaysOnline(sock);
    } catch (err) {
      console.error("[alwaysOnline]", err.message);
    }
    notifyOwner(
      null,
      `✅ <b>Bot Connected</b>\n` + `━━━━━━━━━━━━━━\n` + `📱 Successfully connected to WhatsApp.`,
    );
  }

  if (qr) {
    console.log("📱 QR Code received for scanning");
  }
};

export default getConnectionUpdate;
