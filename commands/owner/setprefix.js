import { getBotPrefix, setBotPrefix, isValidPrefix } from "../../utils/botSettings.js";
import { t } from "../../utils/i18n.js";

// The prefix changes at runtime with no restart: the dispatcher reads it
// from Settings {_id:"botPrefix"} (cached in memory, refreshed at most
// every 60 seconds) and falls back to process.env.PREFIX, then "-".
// Plugins use the same prefix, because they read msgInfoObj.prefix.
const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping } = msgInfoObj;
  const lang = msgInfoObj.lang || "en";
  const char = args[0] || "";

  try {
    if (!char) {
      const current = await getBotPrefix();
      return sendMessageWTyping(
        from,
        {
          text: t(
            "stage5.auto.prefixCurrent",
            lang,
            { prefix: current },
            `Current prefix is ${current}. Use -setprefix <character> to change it.`,
          ),
        },
        { quoted: msg },
      );
    }
    if (!isValidPrefix(char)) {
      return sendMessageWTyping(
        from,
        {
          text: t(
            "stage5.auto.prefixInvalid",
            lang,
            {},
            "Prefix must be exactly one character, not a letter, digit or space. Try . or ! or # instead.",
          ),
        },
        { quoted: msg },
      );
    }
    const saved = await setBotPrefix(char);
    return sendMessageWTyping(
      from,
      {
        text: t(
          "stage5.auto.prefixSet",
          lang,
          { prefix: saved },
          `Prefix is now ${saved}. Commands start with ${saved} from now on, no restart needed.`,
        ),
      },
      { quoted: msg },
    );
  } catch (err) {
    console.error("[setprefix]", err.message);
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
  cmd: ["setprefix"],
  desc: "Change the bot command prefix at runtime, no restart needed. One symbol, not a letter, digit or space.",
  usage: "setprefix <character>",
  handler,
});
