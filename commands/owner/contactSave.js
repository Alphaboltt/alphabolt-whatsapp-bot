import {
  contactSaverStatus,
  setContactSaverEnabled,
} from "../../features/contactSaver.js";

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping } = msgInfoObj;
  try {
    const action = (args[0] || "status").toLowerCase();
    if (action === "on" || action === "off") {
      await setContactSaverEnabled(action === "on");
      return sendMessageWTyping(
        from,
        { text: `📇 *Auto contact saving* is now *${action.toUpperCase()}*.` },
        { quoted: msg }
      );
    }
    const s = await contactSaverStatus();
    const google = !s.googleConfigured
      ? "❌ not connected"
      : s.tokenDead
        ? "⚠️ token expired, reconnect needed"
        : "✅ connected";
    const recent = s.recent.length
      ? "\n\n*Recently saved:*\n" + s.recent.map((r) => `• ${r.name} (+${r.digits})`).join("\n")
      : "";
    const text =
      `📇 *Auto Contact Saving (DMs only)*\n\n` +
      `• State: ${s.enabled ? "✅ ON" : "❌ OFF"}\n` +
      `• Google Contacts: ${google}\n` +
      `• Saved by bot: ${s.saved}\n` +
      `• Already in contacts (skipped): ${s.existing}` +
      recent +
      `\n\n_Use -contactsave on|off to switch._`;
    return sendMessageWTyping(from, { text }, { quoted: msg });
  } catch (err) {
    console.error("[contactsave]", err);
    return sendMessageWTyping(
      from,
      { text: "❌ Contact saver error: " + err.message },
      { quoted: msg }
    );
  }
};

export default () => ({
  cmd: ["contactsave", "csave"],
  desc: "Auto-save new DM senders to Google Contacts. on|off|status.",
  usage: "contactsave on|off|status",
  handler,
});
