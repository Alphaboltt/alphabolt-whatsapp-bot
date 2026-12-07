import { getGroupDoc, updateGroupDoc } from "../../../utils/settingsStore.js";
import { t } from "../../../utils/i18n.js";

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping } = msgInfoObj;
  const lang = msgInfoObj.lang || "en";
  const evv = msgInfoObj.evv || "";

  try {
    if (args[0] === "reset") {
      await updateGroupDoc(from, { goodbye: "" });
      return sendMessageWTyping(
        from,
        { text: t("stage5.groups.goodbyeCleared", lang, {}, "Goodbye message cleared.") },
        { quoted: msg },
      );
    }
    if (!args[0]) {
      const doc = await getGroupDoc(from);
      const current = doc?.goodbye || "";
      return sendMessageWTyping(
        from,
        {
          text: current
            ? t(
                "stage5.groups.goodbyeCurrent",
                lang,
                { text: current },
                `Goodbye message: ${current}`,
              )
            : t(
                "stage5.groups.goodbyeNone",
                lang,
                {},
                "No goodbye message set. Use -setgoodbye followed by a message to set one.",
              ),
        },
        { quoted: msg },
      );
    }
    await updateGroupDoc(from, { goodbye: evv });
    return sendMessageWTyping(
      from,
      { text: t("stage5.groups.goodbyeSet", lang, { text: evv }, `Goodbye message set: ${evv}`) },
      { quoted: msg },
    );
  } catch (err) {
    console.error("[setgoodbye]", err.message);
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
  cmd: ["setgoodbye"],
  desc: "Set the goodbye message for members who leave, or reset it.",
  usage: "setgoodbye <message> | reset",
  handler,
});
