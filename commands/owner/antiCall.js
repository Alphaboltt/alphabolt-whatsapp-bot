// -anticall (Queen-Riam merge, Phase 1, 2026-12-07).
// Owner only (gated by core/messages.js). Sets how the bot handles
// incoming WhatsApp calls:
//   -anticall decline — reject every call (default)
//   -anticall off     — let calls ring, do nothing
//   -anticall block   — reject the call and block the caller
import { getBotData, bot } from "../../db/botData.js";

const MODES = ["off", "decline", "block"];

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, prefix } = msgInfoObj;

  const data = await getBotData();
  const current = data?.antiCall || "decline";
  const mode = (args[0] || "").toLowerCase();

  if (!mode) {
    return sendMessageWTyping(
      from,
      {
        text:
          `📞 *Anti-Call*\n━━━━━━━━━━━━━━━━\n` +
          `Current mode: *${current}*\n\n` +
          `• *decline* — reject every call (default)\n` +
          `• *off* — let calls ring, do nothing\n` +
          `• *block* — reject the call and block the caller\n\n` +
          `Usage: \`${prefix}anticall <off|decline|block>\``,
      },
      { quoted: msg },
    );
  }

  if (!MODES.includes(mode)) {
    return sendMessageWTyping(
      from,
      { text: `❌ Unknown mode. Use: ${prefix}anticall off | decline | block` },
      { quoted: msg },
    );
  }

  await bot.updateOne({ _id: "bot" }, { $set: { antiCall: mode } });
  sendMessageWTyping(from, { text: `📞 Anti-call mode set to *${mode}*.` }, { quoted: msg });
};

export default () => ({
  cmd: ["anticall"],
  desc: "Set how incoming WhatsApp calls are handled: off, decline or block.",
  usage: "anticall | anticall <off|decline|block>",
  section: "owner",
  handler,
});
