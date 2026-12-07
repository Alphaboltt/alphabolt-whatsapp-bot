// Bot language selection (Stage 5 i18n).
//   -language            list the supported languages + the current one
//   -language <code>     set the language: in a group this sets the GROUP
//                         language (group admins, moderators or the owner
//                         only); in a DM anyone sets their OWN language.
// Alias: -lang. Every reply goes through t(), so the command itself is
// translated into the language it reports or sets.
import { SUPPORTED_LANGS, getLang, setLang, t } from "../../utils/i18n.js";
import { isModeratorJid } from "../../utils/roles.js";

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, isGroup, isGroupAdmin, isOwner, senderJid, prefix } = msgInfoObj;
  const reply = (text) => sendMessageWTyping(from, { text }, { quoted: msg });
  const lang = msgInfoObj.lang || (await getLang(from, senderJid).catch(() => "en"));

  const code = (args[0] || "").toLowerCase().trim();

  // Plain -language: list the six languages and the current one.
  if (!code) {
    const list = Object.entries(SUPPORTED_LANGS)
      .map(([c, name]) => `➸ *${c}* — ${name}`)
      .join("\n");
    const text =
      `🌐 *${t("language.title", lang)}*\n\n` +
      `${list}\n\n` +
      `${t("language.current", lang, { language: SUPPORTED_LANGS[lang] || lang })}\n` +
      `${t(isGroup ? "language.scopeGroup" : "language.scopeUser", lang)}\n` +
      `${t("language.listHint", lang, { prefix: prefix || "-" })}`;
    return reply(text);
  }

  if (!SUPPORTED_LANGS[code]) {
    return reply(
      t("language.invalid", lang, { code, prefix: prefix || "-" }),
    );
  }

  // In a group this sets the language for everyone in the group, so only
  // group admins, moderators or the owner may do it. In a DM anyone sets
  // their own language.
  if (isGroup) {
    const isModerator = await isModeratorJid(sock, senderJid).catch(() => false);
    if (!isGroupAdmin && !isOwner && !isModerator) {
      return reply(t("common.noPermission", lang));
    }
    try {
      await setLang("group", from, code);
    } catch (err) {
      console.error("[language] set group language failed:", err.message);
      return reply(t("common.error", lang));
    }
    // Reply in the language that was just set, so the user sees it work.
    return reply(t("language.setGroup", code, { language: SUPPORTED_LANGS[code] }));
  }

  try {
    await setLang("user", senderJid, code);
  } catch (err) {
    console.error("[language] set user language failed:", err.message);
    return reply(t("common.error", lang));
  }
  return reply(t("language.setUser", code, { language: SUPPORTED_LANGS[code] }));
};

export default () => ({
  cmd: ["language", "lang"],
  desc: "See or change the bot language for this group or for yourself.",
  usage: "language | language <code>",
  section: "tools",
  handler,
});
