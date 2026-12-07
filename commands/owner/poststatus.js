import { downloadMediaMessage } from "baileys";
import { t } from "../../utils/i18n.js";

// Post a text status, or an image status when replying to an image.
// The image path downloads the replied image; a failure there falls back
// to a plain text status instead of failing the whole command.
const quotedImage = (msg) => {
  const ctx = msg?.message?.extendedTextMessage?.contextInfo;
  return ctx?.quotedMessage?.imageMessage ? ctx.quotedMessage : null;
};

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping } = msgInfoObj;
  const lang = msgInfoObj.lang || "en";
  const text = (msgInfoObj.evv || "").trim();

  if (!text && !msg?.message?.imageMessage && !quotedImage(msg)) {
    return sendMessageWTyping(
      from,
      { text: t("stage5.auto.poststatusEmpty", lang, {}, "Give some text to post as a status.") },
      { quoted: msg },
    );
  }

  try {
    const directImage = msg?.message?.imageMessage
      ? msg
      : quotedImage(msg)
        ? { ...msg, message: quotedImage(msg) }
        : null;
    if (directImage) {
      try {
        const buffer = await downloadMediaMessage(
          directImage,
          "buffer",
          {},
          {
            reuploadRequest: sock.updateMediaMessage,
          },
        );
        if (buffer?.length) {
          await sock.sendMessage("status@broadcast", { image: buffer, caption: text });
          return sendMessageWTyping(
            from,
            { text: t("stage5.auto.poststatusSent", lang, {}, "Status posted.") },
            { quoted: msg },
          );
        }
      } catch (err) {
        console.error("[poststatus] image download failed, posting text only:", err.message);
      }
    }
    await sock.sendMessage("status@broadcast", { text: text || " " });
    return sendMessageWTyping(
      from,
      { text: t("stage5.auto.poststatusSent", lang, {}, "Status posted.") },
      { quoted: msg },
    );
  } catch (err) {
    console.error("[poststatus]", err.message);
    return sendMessageWTyping(
      from,
      {
        text: t(
          "stage5.auto.poststatusFailed",
          lang,
          {},
          "Could not post that status. Try again later.",
        ),
      },
      { quoted: msg },
    );
  }
};

export default () => ({
  cmd: ["poststatus"],
  desc: "Post a text status, or an image status when replying to an image.",
  usage: "poststatus <text> | reply to an image",
  handler,
});
