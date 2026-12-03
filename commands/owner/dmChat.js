import {
  isDmChatbotEnabled,
  setDmChatbotEnabled,
} from "../../features/dmChatbot.js";

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping } = msgInfoObj;
  try {
    const action = (args[0] || "status").toLowerCase();
    if (action === "on" || action === "off") {
      await setDmChatbotEnabled(action === "on");
      return sendMessageWTyping(
        from,
        {
          text:
            action === "on"
              ? `🤖 *DM chatbot* is now *ON*. Bolt will reply in DMs again.`
              : `🤖 *DM chatbot* is now *OFF*. Bolt will stay quiet in DMs until you turn it back on with *-dmchat on*.`,
        },
        { quoted: msg }
      );
    }
    const on = await isDmChatbotEnabled();
    return sendMessageWTyping(
      from,
      {
        text: `🤖 *DM Chatbot*\n\n• State: ${on ? "✅ ON" : "❌ OFF"}\n\n_Use -dmchat on|off to switch. Group chatbot is separate (-toggle bolt)._`,
      },
      { quoted: msg }
    );
  } catch (err) {
    console.error("[dmchat]", err);
    return sendMessageWTyping(
      from,
      { text: "❌ DM chatbot error: " + err.message },
      { quoted: msg }
    );
  }
};

export default () => ({
  cmd: ["dmchat", "dmchatbot"],
  desc: "Turn the Bolt chatbot on/off in DMs. on|off|status.",
  usage: "dmchat on|off|status",
  handler,
});
