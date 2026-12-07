import { getTableText, resolveLeague, leagueMenuText } from "../../../features/leagueTables.js";

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, prefix, command } = msgInfoObj;

  // Direct league commands: -epl, -laliga, -seriea, -bundesliga, -ligue1
  // -table / -standings / -league take the league as an argument.
  const league = resolveLeague(command) || resolveLeague(args[0] || "");
  if (!league) {
    return sendMessageWTyping(from, { text: leagueMenuText(prefix) }, { quoted: msg });
  }

  try {
    const text = await getTableText(league);
    return sendMessageWTyping(from, { text }, { quoted: msg });
  } catch (err) {
    console.error("[table]", err?.message || err);
    return sendMessageWTyping(
      from,
      { text: `⚠️ Couldn't fetch the ${league.name} table right now. Try again in a minute.` },
      { quoted: msg },
    );
  }
};

export default () => ({
  cmd: ["table", "standings", "league", "epl", "laliga", "seriea", "bundesliga", "ligue1"],
  section: "football",
  desc: "League tables for Europe's top 5 leagues. Usage: -table epl | laliga | seriea | bundesliga | ligue1 (or just -epl, -laliga, etc.)",
  usage: "table [epl|laliga|seriea|bundesliga|ligue1]",
  handler,
});
