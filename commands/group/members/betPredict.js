import { buildPredictions, buildPlayerProps } from "../../../features/betPredict.js";

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, command } = msgInfoObj;
  try {
    const teamQuery = args.join(" ").trim();

    if (command === "props" || command === "players") {
      if (!teamQuery) {
        return sendMessageWTyping(
          from,
          { text: "Usage: *-props <team>* e.g. -props Arsenal" },
          { quoted: msg },
        );
      }
      const res = await buildPlayerProps(teamQuery);
      if (!res) {
        return sendMessageWTyping(
          from,
          { text: `No player data found for *${teamQuery}* today or tomorrow.` },
          { quoted: msg },
        );
      }
      return sendMessageWTyping(
        from,
        {
          text:
            `🎲 *Player Props: ${res.match.home} vs ${res.match.away}*\n\n${res.props}\n\n` +
            `_Rates from this season's numbers. Football no get guarantee, bet only wetin you fit afford to lose._`,
        },
        { quoted: msg },
      );
    }

    const body = await buildPredictions({ teamQuery });
    if (!body) {
      return sendMessageWTyping(
        from,
        {
          text: teamQuery
            ? `No match found for *${teamQuery}* today or tomorrow in the top 5 leagues.`
            : "No more matches left today in the top 5 leagues. Try again tomorrow.",
        },
        { quoted: msg },
      );
    }
    const title = teamQuery ? `🎲 *Bet Prediction: ${teamQuery}*` : "🎲 *Today's Bet Predictions*";
    let propsText = "";
    if (teamQuery) {
      const res = await buildPlayerProps(teamQuery).catch(() => null);
      if (res) propsText = `\n\n${res.props}`;
    }
    return sendMessageWTyping(
      from,
      {
        text:
          `${title}\n\n${body}${propsText}\n\n` +
          `_Picks come from form and league position. Football no get guarantee, bet only wetin you fit afford to lose._`,
      },
      { quoted: msg },
    );
  } catch (err) {
    console.error("[betPredict]", err);
    return sendMessageWTyping(
      from,
      { text: "❌ Prediction failed: " + err.message },
      { quoted: msg },
    );
  }
};

export default () => ({
  cmd: ["bet", "predict", "prediction", "props", "players"],
  section: "football",
  desc: "Bet predictions from form and league position. -bet for today's matches, -bet <team> adds player props (most shots, shots on target lean, scorer, assists, saves). -props <team> for player props only.",
  usage: "bet | bet <team> | props <team>",
  handler,
});
