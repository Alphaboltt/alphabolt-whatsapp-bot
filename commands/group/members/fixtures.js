import { getFixturesText } from "../../../features/liveScores.js";

const LEAGUE_LIST = "epl, laliga, seriea, bundesliga, ligue1, ucl, europa, saudi";

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, prefix } = msgInfoObj;

  if ((args[0] || "").toLowerCase() === "help") {
    const text =
      `📅 *Fixtures*\n━━━━━━━━━━━━━━━━\n` +
      `${prefix}fixtures — upcoming fixtures for the next 3 days, all 8 leagues.\n` +
      `${prefix}fixtures epl — one league, next 7 days. Leagues: ${LEAGUE_LIST}.\n` +
      `${prefix}fixtures ucl 5 — one league, next 5 days (1-7).\n\n` +
      `Today's matches with live scores are on ${prefix}scores.`;
    return sendMessageWTyping(from, { text }, { quoted: msg });
  }

  // -fixtures [league] [days]: the league is a name, days is a bare number.
  let leagueKey = "";
  let days = 0;
  for (const arg of args.slice(0, 2)) {
    if (!arg) continue;
    if (/^\d+$/.test(arg)) days = parseInt(arg, 10);
    else leagueKey = arg;
  }

  try {
    const text = await getFixturesText(leagueKey, days);
    return sendMessageWTyping(from, { text }, { quoted: msg });
  } catch (err) {
    console.error("[fixtures]", err?.message || err);
    return sendMessageWTyping(
      from,
      { text: "⚠️ Couldn't fetch fixtures right now. Try again in a minute." },
      { quoted: msg },
    );
  }
};

export default () => ({
  cmd: ["fixtures", "fixture"],
  section: "football",
  desc: "Upcoming fixtures for all 8 leagues. -fixtures for the next 3 days, or -fixtures epl|laliga|seriea|bundesliga|ligue1|ucl|europa|saudi [days] for one league.",
  usage: "fixtures [league] [days]",
  handler,
});
