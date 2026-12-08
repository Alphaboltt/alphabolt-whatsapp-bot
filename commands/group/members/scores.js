import { getTodayScoresText } from "../../../features/liveScores.js";

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, prefix } = msgInfoObj;

  if ((args[0] || "").toLowerCase() === "help") {
    const text =
      `⚽ *Live Scores*\n━━━━━━━━━━━━━━━━\n` +
      `${prefix}scores — today's matches in all 8 leagues with live scores.\n` +
      `${prefix}fixtures — upcoming fixtures: next 3 days for all leagues, or ${prefix}fixtures epl for one league.\n\n` +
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
  desc: "Today's matches with live scores, all 8 leagues (EPL, La Liga, Serie A, Bundesliga, Ligue 1, UCL, Europa, Saudi). Turn on automatic goal alerts with -toggle livescore on.",
  usage: "scores [help]",
  handler,
});
