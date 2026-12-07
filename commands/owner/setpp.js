// Set the bot's profile picture (Stage 5). Owner only.
//   -setpp   reply to an image with this command
// The image is downloaded from the quoted message and sent to WhatsApp
// with sock.updateProfilePicture on the bot's own JID. The dispatcher
// already gates owner-bucket commands to the owner; the in-handler check
// below is a second guard because this changes the bot's own identity.
import { downloadMediaMessage } from "baileys";
import { t } from "../../utils/i18n.js";

// Exported with an injectable downloader so tests can drive it without
// a WhatsApp connection; the handler passes the real one.
export const downloadQuotedImage = async (msg, quotedMessage, download = downloadMediaMessage) => {
  if (!quotedMessage?.imageMessage) return null;
  const mediaMsg = { ...msg, message: quotedMessage };
  return download(mediaMsg, "buffer", {});
};

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, isOwner, extendedMessageOriginal, lang } = msgInfoObj;
  const reply = (text) => sendMessageWTyping(from, { text }, { quoted: msg });

  if (!isOwner) {
    return reply(t("common.onlyOwner", lang));
  }

  const quoted = extendedMessageOriginal?.quotedMessage;
  if (!quoted?.imageMessage) {
    return reply(
      t(
        "stage5.features.setppUsage",
        lang,
        {},
        "Reply to an image with -setpp to set it as my profile picture.",
      ),
    );
  }

  try {
    const buffer = await downloadQuotedImage(msg, quoted);
    if (!buffer?.length) throw new Error("empty image");
    await sock.updateProfilePicture(sock.user.id, buffer);
    return reply(t("stage5.features.setppDone", lang, {}, "Profile picture updated."));
  } catch (err) {
    console.error("[setpp] failed:", err.message);
    return reply(
      t(
        "stage5.features.setppFailed",
        lang,
        {},
        "Could not update the profile picture. Try another image.",
      ),
    );
  }
};

export default () => ({
  cmd: ["setpp"],
  desc: "Set the bot profile picture. Reply to an image.",
  usage: "setpp (reply to an image)",
  section: "owner",
  handler,
});
