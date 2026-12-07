import { getBotMode, setBotMode, BOT_MODES } from "../../utils/botSettings.js";
import { t } from "../../utils/i18n.js";

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping } = msgInfoObj;
  const lang = msgInfoObj.lang || "en";
  const mode = (args[0] || "").toLowerCase();

  try {
    if (!mode) {
      const current = await getBotMode();
      return sendMessageWTyping(
        from,
        {
          text: t(
            "stage5.auto.modeCurrent",
            lang,
            { mode: current },
            `Bot mode is ${current}. Use -mode public or -mode private.`,
          ),
        },
        { quoted: msg },
      );
    }
    if (!BOT_MODES.includes(mode)) {
      return sendMessageWTyping(
        from,
        { text: t("stage5.auto.modeInvalid", lang, {}, "Mode must be public or private.") },
        { quoted: msg },
      );
    }
    const saved = await setBotMode(mode);
    return sendMessageWTyping(
      from,
      {
        text:
          saved === "private"
            ? t(
                "stage5.auto.modeSetPrivate",
                lang,
                {},
                "Bot mode is now private. Only the owner and sudo users can run commands.",
              )
            : t(
                "stage5.auto.modeSetPublic",
                lang,
                {},
                "Bot mode is now public. Everyone can run commands again.",
              ),
      },
      { quoted: msg },
    );
  } catch (err) {
    console.error("[mode]", err.message);
    return sendMessageWTyping(
      from,
      {
        text: t(
          "common.error",
          lang,
          {},
          "Sorry, I encountered an error processing your message. Please try again.",
        ),
      },
      { quoted: msg },
    );
  }
};

export default () => ({
  cmd: ["mode"],
  desc: "Set the bot-wide command mode: public (everyone) or private (owner and sudo only).",
  usage: "mode public|private",
  handler,
});
