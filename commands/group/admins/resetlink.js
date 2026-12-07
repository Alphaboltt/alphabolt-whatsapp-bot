import { t } from "../../../utils/i18n.js";

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, groupAdmins, botNumber } = msgInfoObj;
  const lang = msgInfoObj.lang || "en";

  if (!botNumber?.some((n) => groupAdmins?.includes(n))) {
    return sendMessageWTyping(
      from,
      { text: t("stage5.groups.notBotAdmin", lang, {}, "The bot is not an admin here.") },
      { quoted: msg },
    );
  }

  try {
    const code = await sock.groupRevokeInvite(from);
    if (!code) {
      return sendMessageWTyping(
        from,
        {
          text: t(
            "stage5.groups.resetlinkFailed",
            lang,
            {},
            "Could not reset the invite link. Try again later.",
          ),
        },
        { quoted: msg },
      );
    }
    const link = `https://chat.whatsapp.com/${code}`;
    return sendMessageWTyping(
      from,
      { text: t("stage5.groups.resetlinkDone", lang, { link }, `New invite link: ${link}`) },
      { quoted: msg },
    );
  } catch (err) {
    console.error("[resetlink]", err.message);
    return sendMessageWTyping(
      from,
      {
        text: t(
          "stage5.groups.resetlinkFailed",
          lang,
          {},
          "Could not reset the invite link. Try again later.",
        ),
      },
      { quoted: msg },
    );
  }
};

export default () => ({
  cmd: ["resetlink"],
  desc: "Revoke the old group invite link and send a new one.",
  usage: "resetlink",
  handler,
});
