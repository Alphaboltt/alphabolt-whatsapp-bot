import { startQuiz, stopQuiz, isQuizActive, getQuizStarter } from "../../../features/footballQuiz.js";
import { getQuizTop } from "../../../db/quizScores.js";
import { GAME_START_REFUSAL, denyGameStart } from "../../../utils/gameGate.js";

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, isGroup, senderJid, isGroupAdmin, isOwner, prefix, updateName } = msgInfoObj;

  if (!isGroup) {
    return sendMessageWTyping(from, { text: "❎ The football quiz is for groups. Add me to a group and try there!" }, { quoted: msg });
  }

  const sub = (args[0] || "").toLowerCase();

  if (sub === "help") {
    const text =
      `⚽ *Football Quiz*\n━━━━━━━━━━━━━━━━\n` +
      `${prefix}quiz — start a game. Interested players type *join* (30 seconds to enter).\n` +
      `Then everyone picks the club they support.\n` +
      `20 questions each, turn by turn, 10 seconds per question:\n` +
      `• First 5: about your club\n` +
      `• Next 10: mixed football questions\n` +
      `• Last 5: career paths (guess the player)\n\n` +
      `${prefix}quiz top — all-time leaderboard\n` +
      `${prefix}quiz stop — end the current game\n\n` +
      `Correct answer = 10 pts (+5 speed bonus if under 5 seconds).\n` +
      `Surname only is fine (e.g. "Rooney"), and abbreviations count too (CR7, LM10, Man Utd, Man U, Westham). Just spell it right — wrong spelling, no points.`;
    return sendMessageWTyping(from, { text }, { quoted: msg });
  }

  if (sub === "top") {
    const top = await getQuizTop(from, 10);
    if (!top.length) {
      return sendMessageWTyping(from, { text: "🏆 No quiz points yet in this group. Start a game with " + prefix + "quiz!" }, { quoted: msg });
    }
    const medals = ["🥇", "🥈", "🥉"];
    const lines = top.map(
      (r, i) => `${medals[i] || `${i + 1}.`} ${r.name} — ${r.points} pts (${r.correct} correct)`,
    );
    return sendMessageWTyping(
      from,
      { text: `🏆 *Football Quiz Leaderboard*\n━━━━━━━━━━━━━━━━\n${lines.join("\n")}` },
      { quoted: msg },
    );
  }

  if (sub === "stop") {
    if (!isQuizActive(from)) {
      return sendMessageWTyping(from, { text: "No quiz is running right now." }, { quoted: msg });
    }
    const starter = getQuizStarter(from);
    if (!isOwner && !isGroupAdmin && senderJid !== starter) {
      return sendMessageWTyping(from, { text: "❎ Only the person who started the quiz (or a group admin) can stop it." }, { quoted: msg });
    }
    await stopQuiz(sock, from);
    return;
  }

  // Start a game — owner only (2026-12-11)
  if (denyGameStart(msgInfoObj)) {
    return sendMessageWTyping(from, { text: GAME_START_REFUSAL }, { quoted: msg });
  }
  if (isQuizActive(from)) {
    return sendMessageWTyping(from, { text: `⚽ A quiz is already running! Type *join* if entries are still open, or use ${prefix}quiz stop to end it.` }, { quoted: msg });
  }

  const res = await startQuiz(sock, from, {
    startedBy: senderJid,
    startedByName: updateName,
  });
  if (!res.ok) {
    return sendMessageWTyping(from, { text: "❎ Could not start the quiz. Try again." }, { quoted: msg });
  }
};

export default () => ({
  cmd: ["quiz", "footballquiz", "trivia"],
  section: "games",
  desc: "Football quiz game for the group: join, pick your club, 20 questions each turn by turn.",
  usage: "quiz [top|stop|help]",
  handler,
});
