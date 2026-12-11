import { startMostLikely, stopMostLikely, isMostLikelyActive, getMostLikelyStarter } from "../../../features/mostLikely.js";
import { GAME_START_REFUSAL, denyGameStart } from "../../../utils/gameGate.js";

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, isGroup, senderJid, isGroupAdmin, isOwner, prefix } = msgInfoObj;

  if (!isGroup) {
    return sendMessageWTyping(from, { text: "❎ Most Likely To is for groups. Add me to a group and try there!" }, { quoted: msg });
  }

  const sub = (args[0] || "").toLowerCase();

  if (sub === "help") {
    const text =
      `🎲 *Most Likely To*\n━━━━━━━━━━━━━━━━\n` +
      `${prefix}mostlikely — start a round. The bot asks "Who is most likely to...?"\n\n` +
      `Tag (@) the person you pick. 60 seconds to vote.\n` +
      `One vote per person, and you can change your vote by tagging someone else.\n` +
      `When time is up, the bot announces the top 3.\n\n` +
      `${prefix}mostlikely stop — close voting early and show results`;
    return sendMessageWTyping(from, { text }, { quoted: msg });
  }

  if (sub === "stop") {
    if (!isMostLikelyActive(from)) {
      return sendMessageWTyping(from, { text: "No Most Likely To round is running right now." }, { quoted: msg });
    }
    const starter = getMostLikelyStarter(from);
    if (!isOwner && !isGroupAdmin && senderJid !== starter) {
      return sendMessageWTyping(from, { text: "❎ Only the person who started the round (or a group admin) can stop it." }, { quoted: msg });
    }
    await stopMostLikely(sock, from);
    return;
  }

  // Start a round — owner only (2026-12-11)
  if (denyGameStart(msgInfoObj)) {
    return sendMessageWTyping(from, { text: GAME_START_REFUSAL }, { quoted: msg });
  }
  if (isMostLikelyActive(from)) {
    return sendMessageWTyping(from, { text: `🎲 A Most Likely To round is already running! Tag your pick, or use ${prefix}mostlikely stop to close it.` }, { quoted: msg });
  }

  const res = await startMostLikely(sock, from, { startedBy: senderJid });
  if (!res.ok) {
    return sendMessageWTyping(from, { text: "❎ Could not start Most Likely To. Try again." }, { quoted: msg });
  }
};

export default () => ({
  cmd: ["mostlikely", "mlt"],
  section: "games",
  desc: "Most Likely To voting game: tag who fits the prompt, bot announces the winner.",
  usage: "mostlikely [stop|help]",
  handler,
});
