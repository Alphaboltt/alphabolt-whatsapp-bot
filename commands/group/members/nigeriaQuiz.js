import {
  startNigeriaQuiz,
  stopNigeriaQuiz,
  isNigeriaQuizActive,
  getNigeriaQuizStarter,
} from "../../../features/nigeriaQuiz.js";
import { getNigeriaQuizTop } from "../../../db/nigeriaQuizScores.js";
import { GAME_START_REFUSAL, denyGameStart } from "../../../utils/gameGate.js";

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, isGroup, senderJid, isGroupAdmin, isOwner, prefix, updateName } = msgInfoObj;

  if (!isGroup) {
    return sendMessageWTyping(from, { text: "❎ The Nigeria quiz is for groups. Add me to a group and try there!" }, { quoted: msg });
  }

  const sub = (args[0] || "").toLowerCase();

  if (sub === "help" || sub === "") {
    const text =
      `🇳🇬 *Nigeria Quiz* — 100 questions in the bank!\n━━━━━━━━━━━━━━━━\n` +
      `*Type 1 — Race:* ${prefix}naijaquiz race\n` +
      `Everyone answers at once, first correct answer wins the points. 4 rounds: 🏛️ Political (10) • 🍲 Food (10) • 🎭 Cultural (10) • 🎲 Random (20)\n\n` +
      `*Type 2 — Turn by turn:* ${prefix}naijaquiz join\n` +
      `Type *join* during the 90-second join phase (the bot tags everyone every 10 seconds), then 50 questions are asked one player at a time, in join order.\n\n` +
      `${prefix}naijaquiz top — all-time leaderboard\n` +
      `${prefix}naijaquiz stop — end the current game\n\n` +
      `Correct answer = 10 pts (+5 speed bonus if under 5 seconds). 20 seconds per question.`;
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

  // Start a game — owner only (2026-12-11)
  if (denyGameStart(msgInfoObj)) {
    return sendMessageWTyping(from, { text: GAME_START_REFUSAL }, { quoted: msg });
  }
  if (isNigeriaQuizActive(from)) {
    return sendMessageWTyping(from, { text: `🇳🇬 A Nigeria quiz is already running! Join in or use ${prefix}naijaquiz stop to end it.` }, { quoted: msg });
  }

  const mode = ["join", "turn", "2"].includes(sub) ? "turn" : "race";
  const res = await startNigeriaQuiz(sock, from, {
    startedBy: senderJid,
    startedByName: updateName,
    mode,
  });
  if (!res.ok) {
    return sendMessageWTyping(from, { text: "❎ Could not start the Nigeria quiz. Try again." }, { quoted: msg });
  }
};

export default () => ({
  cmd: ["naijaquiz", "nigeriaquiz", "naija"],
  section: "games",
  desc: "Nigeria quiz game for the group: 100-question bank, two modes. -naijaquiz race (first correct answer wins) or -naijaquiz join (type join, then turn-by-turn questions).",
  usage: "naijaquiz [race|join|top|stop|help]",
  handler,
});
