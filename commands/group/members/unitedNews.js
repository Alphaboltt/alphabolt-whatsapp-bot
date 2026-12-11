import { getUnitedNewsText, getUnitedStatus } from "../../../features/unitedNews.js";
import { getGroupData, group } from "../../../db/groupData.js";

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, prefix, isOwner, isGroup } = msgInfoObj;
  const sub = (args[0] || "").toLowerCase();
  const reply = (text) => sendMessageWTyping(from, { text }, { quoted: msg });

  if (!sub) return reply(await getUnitedNewsText(6));
  if (sub === "help") return reply(`🔴 *Manchester United News*\n━━━━━━━━━━━━━━━━\n${prefix}unitednews — latest United news now\n${prefix}unitednews status — sources and health\n${prefix}toggle unitednews on|off — automatic United updates in this group (owner)`);
  if (sub === "status" || sub === "sources") {
    const s = await getUnitedStatus();
    const lines = s.sources.map((x) => `${x.ok ? "✅" : x.failures ? "❌" : "⏳"} ${x.name}`);
    lines.push(`⚽ United match goal videos come from @Futbol_Goals_Highlights (private goals invite has no public preview)`);
    let groupLine = "";
    if (isGroup) { const d = await getGroupData(from); groupLine = `\nThis group: ${d?.isUnitedNewsOn ? "✅ ON" : "❌ OFF"}`; }
    return reply(`🔴 *United News Engine*\n━━━━━━━━━━━━━━━━\nPolling every ${s.pollMs / 1000}s${groupLine}\n${lines.join("\n")}`);
  }
  if (sub === "on" || sub === "off") {
    if (!isOwner) return reply("🚫 Only the bot owner can change this.");
    if (!isGroup) return reply("Use in a group.");
    await group.updateOne({ _id: from }, { $set: { isUnitedNewsOn: sub === "on" } });
    return reply(`${sub === "on" ? "✅" : "❌"} Manchester United news turned *${sub}* for this group.`);
  }
  return reply(`Usage: ${prefix}unitednews [status|on|off]`);
};

export default () => ({
  cmd: ["unitednews", "munews", "manutdnews"],
  section: "football",
  desc: "Manchester United only news: match, lineup, goals and transfers from @manchester, @manchester_utdffc plus Fabrizio Romano, David Ornstein and Vetland filtered to United, and United match goal videos from @Futbol_Goals_Highlights. Automatic updates per group with -toggle unitednews on.",
  usage: "unitednews [status|on|off]",
  handler,
});
