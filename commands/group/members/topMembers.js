// -topmembers (Queen-Riam merge, Phase 1, 2026-12-07).
// Top 10 most active members of this group, from the message counts the
// bot already tracks in the Groups document (members[].count).
import { getGroupData } from "../../../db/groupData.js";
import { extractPhoneNumber } from "../../../utils/lid.js";

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, isGroup } = msgInfoObj;

  if (!isGroup) {
    return sendMessageWTyping(from, { text: "❎ Top members only works in groups." }, { quoted: msg });
  }

  const data = await getGroupData(from);
  const members = (data?.members || [])
    .filter((m) => (m.count || 0) > 0)
    .sort((a, b) => (b.count || 0) - (a.count || 0))
    .slice(0, 10);

  if (!members.length) {
    return sendMessageWTyping(
      from,
      { text: "📊 No message activity counted in this group yet." },
      { quoted: msg },
    );
  }

  const medals = ["🥇", "🥈", "🥉"];
  const lines = members.map(
    (m, i) =>
      `${medals[i] || `${i + 1}.`} @${extractPhoneNumber(m.id)} — ${(m.count || 0).toLocaleString()} messages`,
  );
  sendMessageWTyping(
    from,
    {
      text: `🏆 *Top Members*\n━━━━━━━━━━━━━━━━\n${lines.join("\n")}`,
      mentions: members.map((m) => m.id),
    },
    { quoted: msg },
  );
};

export default () => ({
  cmd: ["topmembers", "topmember", "top"],
  desc: "Top 10 most active members of this group.",
  usage: "topmembers",
  section: "group",
  handler,
});
