import { startQuiz, stopQuiz, isQuizActive, getQuizStarter } from "../../../features/footballQuiz.js";
import { getQuizTop } from "../../../db/quizScores.js";

const CATEGORIES = ["career", "trivia", "club", "truefalse"];

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, isGroup, senderJid, isGroupAdmin, isOwner, prefix, updateName } = msgInfoObj;

  if (!isGroup) {
    return sendMessageWTyping(from, { text: "❎ The football quiz is for groups. Add me to a group and try there!" }, { quoted: msg });
  }

  const sub = (args[0] || "").toLowerCase();

  if (sub === "help") {
    const text =
      `⚽ *Football Quiz*\n━━━━━━━━━━━━━━━━\n` +
      `${prefix}quiz — start a mixed game (10 questions)\n` +
      `${prefix}quiz career — guess the player from career paths\n` +
      `${prefix}quiz trivia — general football trivia\n` +
      `${prefix}quiz club — guess the club/team\n` +
      `${prefix}quiz truefalse — true or false\n` +
      `${prefix}quiz top — all-time leaderboard\n` +
      `${prefix}quiz stop — end the current game\n\n` +
      `First correct answer each round wins 10 pts (+5 speed bonus). Just type the answer in the group.`;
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

  // Start a game
  const category = CATEGORIES.includes(sub) ? sub : "mixed";
  if (isQuizActive(from)) {
    return sendMessageWTyping(from, { text: `⚽ A quiz is already running! Answer the questions, or use ${prefix}quiz stop to end it.` }, { quoted: msg });
  }

  const res = await startQuiz(sock, from, {
    category,
    count: 10,
    startedBy: senderJid,
    startedByName: updateName,
  });
  if (!res.ok) {
    return sendMessageWTyping(from, { text: "❎ Could not start the quiz. Try again." }, { quoted: msg });
  }
};

export default () => ({
  cmd: ["quiz", "footballquiz", "trivia"],
  desc: "Football quiz game for the group: trivia, career paths, guess the club, true or false.",
  usage: "quiz [career|trivia|club|truefalse|top|stop|help]",
  handler,
});
