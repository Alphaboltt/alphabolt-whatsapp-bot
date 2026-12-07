// Fetch a member's profile picture (Stage 5).
//   -getpp   tag or reply to a member
// Uses sock.profilePictureUrl, then the bot's SSRF-guarded image fetcher
// to download it. Plain message when they have no picture.
import { t } from "../../../utils/i18n.js";
import { fetchImageBuffer } from "../../../utils/safeFetch.js";

// Exported with an injectable image fetcher so tests can drive it without
// a WhatsApp connection; the handler passes the real one.
export const fetchProfilePicture = async (sock, jid, fetchImage = fetchImageBuffer) => {
  const url = await sock.profilePictureUrl(jid, "image");
  if (!url) return null;
  return fetchImage(url);
};

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, isGroup, extendedMessageOriginal, lang } = msgInfoObj;
  const reply = (text) => sendMessageWTyping(from, { text }, { quoted: msg });

  const target =
    extendedMessageOriginal?.participant ||
    extendedMessageOriginal?.mentionedJid?.[0] ||
    (!isGroup ? from : null);
  if (!target) {
    return reply(
      t(
        "stage5.features.getppUsage",
        lang,
        {},
        "Tag or reply to someone to see their profile picture.",
      ),
    );
  }
  const name = target.split("@")[0];

  try {
    const image = await fetchProfilePicture(sock, target);
    if (!image) {
      return reply(
        t("stage5.features.getppNone", lang, { name }, `${name} has no profile picture.`),
      );
    }
    return sendMessageWTyping(
      from,
      { image, caption: `@${name}`, mentions: [target] },
      { quoted: msg },
    );
  } catch (err) {
    console.error("[getpp] failed:", err.message);
    // WhatsApp answers 404 when a user has no picture set.
    if (String(err.message || "").includes("404")) {
      return reply(
        t("stage5.features.getppNone", lang, { name }, `${name} has no profile picture.`),
      );
    }
    return reply(
      t("stage5.features.getppFailed", lang, {}, "Could not fetch that profile picture."),
    );
  }
};

export default () => ({
  cmd: ["getpp"],
  desc: "Show a member's profile picture. Tag them or reply to them.",
  usage: "getpp @mention | reply",
  section: "tools",
  handler,
});
