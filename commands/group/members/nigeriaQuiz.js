import {
  startNigeriaQuiz,
  stopNigeriaQuiz,
  isNigeriaQuizActive,
  getNigeriaQuizStarter,
} from "../../../features/nigeriaQuiz.js";
import { getNigeriaQuizTop } from "../../../db/nigeriaQuizScores.js";

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, isGroup, senderJid, isGroupAdmin, isOwner, prefix, updateName } = msgInfoObj;

  if (!isGroup) {
    return sendMessageWTyping(from, { text: "❎ The Nigeria quiz is for groups. Add me to a group and try there!" }, { quoted: msg });
  }

  const sub = (args[0] || "").toLowerCase();

  if (sub === "help") {
    const text =
      `🇳🇬 *Nigeria Quiz*\n━━━━━━━━━━━━━━━━\n` +
      `${prefix}naijaquiz — start a game. Anyone can answer, first correct answer wins the points.\n` +
      `4 rounds, 50 questions total:\n` +
      `• 🏛️ Political (10)\n` +
      `• 🍲 Food (10)\n` +
      `• 🎭 Cultural (10)\n` +
      `• 🎲 Random (20)\n\n` +
      `${prefix}naijaquiz top — all-time leaderboard\n` +
      `${prefix}naijaquiz stop — end the current game\n\n` +
      `Correct answer = 10 pts (+5 speed bonus if under 5 seconds). 20 seconds per question.\n` +
      `Round winners and standings are posted after every round.`;
    return sendMessageWTyping(from, { text }, { quoted: msg });
  }

  if (sub === "top") {
    const top = await getNigeriaQuizTop(from, 10);
    if (!top.length) {
      return sendMessageWTyping(from, { text: "🏆 No Nigeria quiz points yet in this group. Start a game with " + prefix + "naijaquiz!" }, { quoted: msg });
    }
    const medals = ["🥇", "🥈", "🥉"];
    const lines = top.map(
      (r, i) => `${medals[i] || `${i + 1}.`} ${r.name} — ${r.points} pts (${r.correct} correct)`,
    );
    return sendMessageWTyping(
      from,
      { text: `🏆 *Nigeria Quiz Leaderboard*\n━━━━━━━━━━━━━━━━\n${lines.join("\n")}` },
      { quoted: msg },
    );
  }

  if (sub === "stop") {
    if (!isNigeriaQuizActive(from)) {
      return sendMessageWTyping(from, { text: "No Nigeria quiz is running right now." }, { quoted: msg });
    }
    const starter = getNigeriaQuizStarter(from);
    if (!isOwner && !isGroupAdmin && senderJid !== starter) {
      return sendMessageWTyping(from, { text: "❎ Only the person who started the quiz (or a group admin) can stop it." }, { quoted: msg });
    }
    await stopNigeriaQuiz(sock, from);
    return;
  }

  if (isNigeriaQuizActive(from)) {
    return sendMessageWTyping(from, { text: `🇳🇬 A Nigeria quiz is already running! Just answer the questions, or use ${prefix}naijaquiz stop to end it.` }, { quoted: msg });
  }

  const res = await startNigeriaQuiz(sock, from, {
    startedBy: senderJid,
    startedByName: updateName,
  });
  if (!res.ok) {
    return sendMessageWTyping(from, { text: "❎ Could not start the Nigeria quiz. Try again." }, { quoted: msg });
  }
};

export default () => ({
  cmd: ["naijaquiz", "nigeriaquiz", "naija"],
  desc: "Nigeria quiz game for the group: 50 questions in 4 rounds, first correct answer wins.",
  usage: "naijaquiz [top|stop|help]",
  handler,
});
