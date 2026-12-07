// -close / -open (Queen-Riam merge, Phase 1, 2026-12-07).
// Group admins only (gated by core/messages.js). Close = only admins can
// send; open = everyone can send.
const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, botNumber, groupAdmins, command, prefix } = msgInfoObj;

  const isBotAdmin = groupAdmins.includes(botNumber[0]) || groupAdmins.includes(botNumber[1]);
  if (!isBotAdmin) {
    return sendMessageWTyping(
      from,
      { text: "❌ I need to be a group admin to close or open the group." },
      { quoted: msg },
    );
  }

  const closing = command === "close";
  try {
    await sock.groupSettingUpdate(from, closing ? "announcement" : "not_announcement");
    sendMessageWTyping(
      from,
      {
        text: closing
          ? `🔒 Group closed. Only admins can send. Use ${prefix}open to open it again.`
          : "🔓 Group opened. Everyone can send again.",
      },
      { quoted: msg },
    );
  } catch (err) {
    console.error(`[closeGroup] ${command} failed:`, err.message);
    sendMessageWTyping(from, { text: `❌ Could not ${command} the group.` }, { quoted: msg });
  }
};

export default () => ({
  cmd: ["close", "open"],
  desc: "Close the group (admins only can send) or open it.",
  usage: "close | open",
  section: "admin",
  handler,
});
