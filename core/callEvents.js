// Anti-call (Queen-Riam merge, Phase 1, 2026-12-07).
// Mode lives in the AuthTable bot document (`antiCall`), set with
// -anticall. Modes:
//   decline — reject the call (default; this bot's behaviour before Phase 1)
//   off     — do nothing, let the call ring
//   block   — reject the call and block the caller
// The owner is notified on Telegram for every rejected/blocked call.
import notifyOwner from "../notify/owner.js";
import { escapeHtml } from "../notify/telegram.js";
import { getBotData } from "../db/botData.js";

let _modeCache = { mode: "decline", expiresAt: 0 };
const getAntiCallMode = async () => {
  if (Date.now() < _modeCache.expiresAt) return _modeCache.mode;
  try {
    const data = await getBotData();
    const mode = ["off", "decline", "block"].includes(data?.antiCall) ? data.antiCall : "decline";
    _modeCache = { mode, expiresAt: Date.now() + 60_000 };
    return mode;
  } catch {
    return "decline";
  }
};

const getCallEvent = async (sock, call) => {
  const mode = await getAntiCallMode();

  for (const c of call) {
    if (c.status === "offer") {
      if (mode === "off") continue;
      try {
        await sock.rejectCall(c.id, c.from);
        let statusText = "Rejected";
        if (mode === "block") {
          try {
            await sock.updateBlockStatus(c.from, "block");
            statusText = "Rejected + blocked";
          } catch (blockErr) {
            console.error(`Failed to block caller ${c.from}:`, blockErr.message);
          }
        }
        notifyOwner(
          sock,
          `📞 <b>Incoming Call</b>\n` +
            `━━━━━━━━━━━━━━\n` +
            `📱 <b>From:</b> <code>${escapeHtml(c.from)}</code>\n` +
            `🚫 <b>Status:</b> ${statusText}`,
        );
      } catch (err) {
        console.error(`Failed to reject call from ${c.from}:`, err.message);
      }
    }
    if (c.status === "ringing") {
      // console.log(`Call is ringing from ${c.from}`);
    }
    if (c.status === "terminated") {
      // console.log(`Call terminated from ${c.from}`);
    }
    if (c.status === "reject") {
      // console.log(`Call reject from ${c.from}`);
    }
  }
};

export default getCallEvent;
