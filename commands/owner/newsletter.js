import messageQueue from "../../queue/messageQueue.js";
import { getSudoList } from "../../utils/botSettings.js";
import { t } from "../../utils/i18n.js";

const ownerJids = () =>
  (process.env.MY_NUMBER || "")
    .split(",")
    .map((n) => n.trim())
    .filter(Boolean)
    .map((n) => `${n.replace(/\D/g, "")}@s.whatsapp.net`);

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping } = msgInfoObj;
  const lang = msgInfoObj.lang || "en";
  const text = (msgInfoObj.evv || "").trim();

  if (!text) {
    return sendMessageWTyping(
      from,
      {
        text: t(
          "stage5.auto.newsletterEmpty",
          lang,
          {},
          "Give some text to send. Example: -newsletter Hello team, the bot is back online.",
        ),
      },
      { quoted: msg },
    );
  }

  try {
    const recipients = [...new Set([...ownerJids(), ...(await getSudoList())])];
    if (recipients.length === 0) {
      return sendMessageWTyping(
        from,
        {
          text: t(
            "stage5.auto.newsletterNoRecipients",
            lang,
            {},
            "No owner or sudo numbers are set, so there is nobody to send to.",
          ),
        },
        { quoted: msg },
      );
    }
    for (const jid of recipients) {
      messageQueue.enqueue(jid, () => sock.sendMessage(jid, { text }), 0);
    }
    return sendMessageWTyping(
      from,
      {
        text: t(
          "stage5.auto.newsletterSent",
          lang,
          { count: recipients.length },
          `Newsletter sent to ${recipients.length} ${recipients.length === 1 ? "person" : "people"} (owner numbers plus sudo users).`,
        ),
      },
      { quoted: msg },
    );
  } catch (err) {
    console.error("[newsletter]", err.message);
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
  cmd: ["newsletter"],
  desc: "Send a message as a DM to the owner numbers plus every sudo user.",
  usage: "newsletter <text>",
  handler,
});
