import { getSudoList, addSudo, removeSudo, normalizeSudoJid } from "../../utils/botSettings.js";
import { t } from "../../utils/i18n.js";

// Sudo is for trusted helpers only, not group admins: a sudo user passes
// the owner gate in the dispatcher, but sudo grants no group-admin rights.
const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping } = msgInfoObj;
  const lang = msgInfoObj.lang || "en";
  const action = (args[0] || "").toLowerCase();

  try {
    if (action === "list") {
      const list = await getSudoList();
      if (list.length === 0) {
        return sendMessageWTyping(
          from,
          {
            text: t(
              "stage5.auto.sudoEmpty",
              lang,
              {},
              "No sudo users. Use -sudo add <number> to add one.",
            ),
          },
          { quoted: msg },
        );
      }
      const lines = list.map((jid) => `- ${jid.split("@")[0]}`);
      return sendMessageWTyping(
        from,
        {
          text:
            t(
              "stage5.auto.sudoList",
              lang,
              { count: list.length },
              `Sudo users (${list.length}):`,
            ) +
            "\n" +
            lines.join("\n"),
        },
        { quoted: msg },
      );
    }

    if (action === "add" || action === "remove") {
      const number = args[1] || "";
      if (!normalizeSudoJid(number)) {
        return sendMessageWTyping(
          from,
          {
            text: t(
              "stage5.auto.sudoInvalid",
              lang,
              {},
              "Give a valid phone number. Example: -sudo add 2348012345678",
            ),
          },
          { quoted: msg },
        );
      }
      if (action === "add") {
        const { added, jid } = await addSudo(number);
        return sendMessageWTyping(
          from,
          {
            text: added
              ? t(
                  "stage5.auto.sudoAdded",
                  lang,
                  { number: jid.split("@")[0] },
                  `${jid.split("@")[0]} is now a sudo user. They can run owner commands.`,
                )
              : t(
                  "stage5.auto.sudoAlready",
                  lang,
                  { number: jid.split("@")[0] },
                  `${jid.split("@")[0]} is already a sudo user.`,
                ),
          },
          { quoted: msg },
        );
      }
      const { removed, jid } = await removeSudo(number);
      return sendMessageWTyping(
        from,
        {
          text: removed
            ? t(
                "stage5.auto.sudoRemoved",
                lang,
                { number: jid.split("@")[0] },
                `${jid.split("@")[0]} is no longer a sudo user.`,
              )
            : t(
                "stage5.auto.sudoNotFound",
                lang,
                { number: jid.split("@")[0] },
                `${jid.split("@")[0]} is not a sudo user.`,
              ),
        },
        { quoted: msg },
      );
    }

    return sendMessageWTyping(
      from,
      {
        text: t(
          "stage5.auto.sudoUsage",
          lang,
          {},
          "Use -sudo add <number>, -sudo remove <number>, or -sudo list.",
        ),
      },
      { quoted: msg },
    );
  } catch (err) {
    console.error("[sudo]", err.message);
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
  cmd: ["sudo"],
  desc: "Manage trusted helpers who can run owner commands: add, remove, or list by phone number.",
  usage: "sudo add|remove|list <number>",
  handler,
});
