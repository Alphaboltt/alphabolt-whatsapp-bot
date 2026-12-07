import { getTodayScoresText } from "../../../features/liveScores.js";

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, prefix } = msgInfoObj;

  if ((args[0] || "").toLowerCase() === "help") {
    const text =
      `⚽ *Live Scores*\n━━━━━━━━━━━━━━━━\n` +
      `${prefix}scores — today's matches in Europe's top 5 leagues with live scores.\n\n` +
      `Want goal alerts in this group automatically? An admin can turn them on with:\n` +
      `${prefix}toggle livescore on\n\n` +
      `Kickoff, goals, red cards, half time and full time get posted here as they happen. A goal video link follows a few minutes after each goal when one is available, and the official highlights link comes after full time.`;
    return sendMessageWTyping(from, { text }, { quoted: msg });
  }

  const text = await getTodayScoresText();
  return sendMessageWTyping(from, { text }, { quoted: msg });
};

export default () => ({
  cmd: ["scores", "livescore", "livescores"],
  section: "football",
  desc: "Today's top-5-league matches with live scores. Turn on automatic goal alerts with -toggle livescore on.",
  usage: "scores [help]",
  handler,
});
