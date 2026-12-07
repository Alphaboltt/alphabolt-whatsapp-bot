// -antibadword (Queen-Riam merge, Phase 1, 2026-12-07).
// Group admins only (gated by core/messages.js). The bot must be a group
// admin to delete or kick. Action: delete (default), warn (3 strikes, then
// removed) or kick. Admins can add/remove custom words per group.
import { getGroupData, group } from "../../../db/groupData.js";
import { DEFAULT_BADWORDS } from "../../../features/groupProtection.js";

const ACTIONS = ["delete", "warn", "kick"];

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, botNumber, groupAdmins, prefix } = msgInfoObj;

  const data = await getGroupData(from);
  if (!data) return sendMessageWTyping(from, { text: "No data found in DB for this group" }, { quoted: msg });

  const isBotAdmin = groupAdmins.includes(botNumber[0]) || groupAdmins.includes(botNumber[1]);
  const cfg = data.antiBadword || { enabled: false, action: "delete" };
  const custom = data.badwords || [];
  const usage =
    `🤬 *Anti-Badword*\n━━━━━━━━━━━━━━━━\n` +
    `Status: *${cfg.enabled ? `ON (${cfg.action})` : "OFF"}*\n` +
    `Custom words: *${custom.length}*\n\n` +
    `${prefix}antibadword on — turn on (deletes by default)\n` +
    `${prefix}antibadword off — turn off\n` +
    `${prefix}antibadword set <delete|warn|kick> — change the action\n` +
    `${prefix}antibadword add <word> — add a custom word\n` +
    `${prefix}antibadword remove <word> — remove a custom word\n` +
    `${prefix}antibadword list — show custom words\n\n` +
    `Admins, the owner and moderators are never filtered.`;

  const sub = (args[0] || "").toLowerCase();

  if (!sub) return sendMessageWTyping(from, { text: usage }, { quoted: msg });

  if (sub === "list") {
    const text = custom.length
      ? `📝 *Custom bad words (${custom.length}):*\n${custom.join(", ")}`
      : "📝 No custom bad words in this group yet. The built-in list still applies when the filter is on.";
    return sendMessageWTyping(from, { text }, { quoted: msg });
  }

  if (sub === "add" || sub === "remove") {
    const word = (args[1] || "").toLowerCase().trim();
    if (!word || word.length < 2) {
      return sendMessageWTyping(from, { text: usage }, { quoted: msg });
    }
    if (sub === "add") {
      if (custom.includes(word) || DEFAULT_BADWORDS.includes(word)) {
        return sendMessageWTyping(from, { text: `*${word}* is already in the filter.` }, { quoted: msg });
      }
      await group.updateOne({ _id: from }, { $addToSet: { badwords: word } });
      return sendMessageWTyping(from, { text: `✅ Added *${word}* to this group's bad-word list.` }, { quoted: msg });
    }
    await group.updateOne({ _id: from }, { $pull: { badwords: word } });
    return sendMessageWTyping(from, { text: `✅ Removed *${word}* from this group's bad-word list.` }, { quoted: msg });
  }

  if (sub === "set") {
    const action = (args[1] || "").toLowerCase();
    if (!ACTIONS.includes(action)) {
      return sendMessageWTyping(from, { text: usage }, { quoted: msg });
    }
    await group.updateOne({ _id: from }, { $set: { "antiBadword.action": action } });
    return sendMessageWTyping(from, { text: `🤬 Anti-badword action set to *${action}*.` }, { quoted: msg });
  }

  if (sub === "on") {
    if (!isBotAdmin) {
      return sendMessageWTyping(
        from,
        { text: "❌ I need to be a group admin to delete bad-word messages." },
        { quoted: msg },
      );
    }
    await group.updateOne({ _id: from }, { $set: { "antiBadword.enabled": true } });
    return sendMessageWTyping(
      from,
      { text: `🤬 *Anti-Badword* turned *ON* for this group. Action: *${cfg.action || "delete"}*.` },
      { quoted: msg },
    );
  }

  if (sub === "off") {
    await group.updateOne({ _id: from }, { $set: { "antiBadword.enabled": false } });
    return sendMessageWTyping(from, { text: "🤬 *Anti-Badword* turned *OFF* for this group." }, { quoted: msg });
  }

  return sendMessageWTyping(from, { text: usage }, { quoted: msg });
};

export default () => ({
  cmd: ["antibadword", "antibadwords"],
  desc: "Filter bad words in this group. Action: delete, warn or kick.",
  usage: "antibadword | antibadword on|off | antibadword set <action> | antibadword add|remove|list",
  section: "admin",
  handler,
});
