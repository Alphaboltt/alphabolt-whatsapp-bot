// -antilink (Queen-Riam merge, Phase 1, 2026-12-07).
// Group admins only (gated by core/messages.js). The bot must be a group
// admin to delete or kick. Action: delete (default), warn (3 strikes, then
// removed) or kick.
import { getGroupData, group } from "../../../db/groupData.js";

const ACTIONS = ["delete", "warn", "kick"];

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, botNumber, groupAdmins, prefix } = msgInfoObj;

  const data = await getGroupData(from);
  if (!data) return sendMessageWTyping(from, { text: "No data found in DB for this group" }, { quoted: msg });

  const isBotAdmin = groupAdmins.includes(botNumber[0]) || groupAdmins.includes(botNumber[1]);
  const cfg = data.antiLink || { enabled: false, action: "delete" };
  const usage =
    `🔗 *Anti-Link*\n━━━━━━━━━━━━━━━━\n` +
    `Status: *${cfg.enabled ? `ON (${cfg.action})` : "OFF"}*\n\n` +
    `${prefix}antilink <delete|warn|kick> on — turn on with that action\n` +
    `${prefix}antilink off — turn off\n\n` +
    `Links from admins, the owner and moderators are never deleted.`;

  const sub = (args[0] || "").toLowerCase();

  if (!sub) return sendMessageWTyping(from, { text: usage }, { quoted: msg });

  if (sub === "off") {
    await group.updateOne({ _id: from }, { $set: { "antiLink.enabled": false } });
    return sendMessageWTyping(from, { text: "🔗 *Anti-Link* turned *OFF* for this group." }, { quoted: msg });
  }

  if (!ACTIONS.includes(sub)) {
    return sendMessageWTyping(from, { text: usage }, { quoted: msg });
  }

  if (args[1]?.toLowerCase() !== "on") {
    return sendMessageWTyping(from, { text: usage }, { quoted: msg });
  }

  if (!isBotAdmin) {
    return sendMessageWTyping(
      from,
      { text: "❌ I need to be a group admin to delete links." },
      { quoted: msg },
    );
  }

  await group.updateOne(
    { _id: from },
    { $set: { antiLink: { enabled: true, action: sub } } },
  );
  sendMessageWTyping(
    from,
    { text: `🔗 *Anti-Link* turned *ON* for this group. Action: *${sub}*.` },
    { quoted: msg },
  );
};

export default () => ({
  cmd: ["antilink"],
  desc: "Block links in this group. Action: delete, warn or kick.",
  usage: "antilink | antilink <delete|warn|kick> on | antilink off",
  section: "admin",
  handler,
});
