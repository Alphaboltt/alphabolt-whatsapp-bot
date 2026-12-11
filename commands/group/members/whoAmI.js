import { startWhoAmI, stopWhoAmI, isWhoAmIActive, getWhoAmIStarter } from "../../../features/whoAmI.js";
import { getWhoAmITop } from "../../../db/whoAmIScores.js";
import { GAME_START_REFUSAL, denyGameStart } from "../../../utils/gameGate.js";

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, isGroup, senderJid, isGroupAdmin, isOwner, prefix } = msgInfoObj;

  if (!isGroup) {
    return sendMessageWTyping(from, { text: "❎ Who Am I is for groups. Add me to a group and try there!" }, { quoted: msg });
  }

  const sub = (args[0] || "").toLowerCase();

  if (sub === "help") {
    const text =
      `🕵️ *Who Am I?*\n━━━━━━━━━━━━━━━━\n` +
      `${prefix}whoami — start a mixed game (football + general)\n` +
      `${prefix}whoami football — footballers only\n` +
      `${prefix}whoami general — general only (music, history, science...)\n\n` +
      `5 people per game. 3 clues each, 20 seconds per clue.\n` +
      `Guess on clue 1 = 30 pts, clue 2 = 20 pts, clue 3 = 10 pts.\n` +
      `Anyone can answer, first correct guess wins the points.\n` +
      `Surname only is fine, but spell it right.\n\n` +
      `${prefix}whoami top — all-time leaderboard\n` +
      `${prefix}whoami stop — end the current game`;
    return sendMessageWTyping(from, { text }, { quoted: msg });
  }

  if (sub === "top") {
    const top = await getWhoAmITop(from, 10);
    if (!top.length) {
      return sendMessageWTyping(from, { text: "🏆 No Who Am I points yet in this group. Start a game with " + prefix + "whoami!" }, { quoted: msg });
    }
    const medals = ["🥇", "🥈", "🥉"];
    const lines = top.map(
      (r, i) => `${medals[i] || `${i + 1}.`} ${r.name} — ${r.points} pts (${r.correct} correct)`,
    );
    return sendMessageWTyping(
      from,
      { text: `🏆 *Who Am I Leaderboard*\n━━━━━━━━━━━━━━━━\n${lines.join("\n")}` },
      { quoted: msg },
    );
  }

  if (sub === "stop") {
    if (!isWhoAmIActive(from)) {
      return sendMessageWTyping(from, { text: "No Who Am I game is running right now." }, { quoted: msg });
    }
    const starter = getWhoAmIStarter(from);
    if (!isOwner && !isGroupAdmin && senderJid !== starter) {
      return sendMessageWTyping(from, { text: "❎ Only the person who started the game (or a group admin) can stop it." }, { quoted: msg });
    }
    await stopWhoAmI(sock, from);
    return;
  }

  // Start a game — owner only (2026-12-11)
  if (denyGameStart(msgInfoObj)) {
    return sendMessageWTyping(from, { text: GAME_START_REFUSAL }, { quoted: msg });
  }
  if (isWhoAmIActive(from)) {
    return sendMessageWTyping(from, { text: `🕵️ A Who Am I game is already running! Use ${prefix}whoami stop to end it.` }, { quoted: msg });
  }

  const mode = sub === "football" ? "football" : sub === "general" ? "general" : "mixed";
  const res = await startWhoAmI(sock, from, { startedBy: senderJid, mode });
  if (!res.ok) {
    return sendMessageWTyping(from, { text: "❎ Could not start Who Am I. Try again." }, { quoted: msg });
  }
};

export default () => ({
  cmd: ["whoami", "guesswho"],
  section: "games",
  desc: "Who Am I game: guess the footballer or famous person from clues.",
  usage: "whoami [football|general|top|stop|help]",
  handler,
});
