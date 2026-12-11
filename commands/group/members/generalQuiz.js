// -gquiz / -gq (Queen-Riam merge, Phase 1, 2026-12-07).
// General-knowledge quiz, solo, 10 questions per game. Named -gquiz on
// purpose: -quiz is the football quiz and stays football.
//   -gquiz            — list categories
//   -gquiz <category> — start (bible, geography, science, history, sports, entertainment)
//   -gq <letter|answer> — answer the current question
//   -gquiz stop       — quit the current game
import { CATEGORY_NAMES, TOTAL_QUESTIONS, startQuiz, answerQuiz, endQuiz } from "../../../features/generalQuiz.js";
import { GAME_START_REFUSAL, denyGameStart } from "../../../utils/gameGate.js";

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, command, senderJid, prefix } = msgInfoObj;
  const send = (text) => sendMessageWTyping(from, { text }, { quoted: msg });

  if (command === "gq" || command === "ganswer") {
    return answerQuiz(send, from, senderJid, args.join(" "));
  }

  const sub = (args[0] || "").toLowerCase();

  if (sub === "stop" || sub === "end" || command === "endgquiz") {
    return endQuiz(send, from, senderJid);
  }

  const available = Object.keys(CATEGORY_NAMES);
  if (!sub || !available.includes(sub)) {
    const text =
      `🧠 *General Quiz*\n\n` +
      `Test your knowledge with ${TOTAL_QUESTIONS} questions!\n\n` +
      `📂 *Categories:*\n` +
      available.map((c) => `• \`${prefix}gquiz ${c}\` — ${CATEGORY_NAMES[c]}`).join("\n") +
      `\n\n_Answer with \`${prefix}gq <letter or answer>\` — e.g. \`${prefix}gq B\`_`;
    return send(text);
  }

  // Start a game — owner only (2026-12-11). Answering (-gq) is unaffected.
  if (denyGameStart(msgInfoObj)) {
    return send(GAME_START_REFUSAL);
  }
  return startQuiz(send, from, senderJid, sub);
};

export default () => ({
  cmd: ["gquiz", "gq", "ganswer", "endgquiz", "generalquiz"],
  desc: "General-knowledge quiz, solo, 10 questions. Categories: bible, geography, science, history, sports, entertainment.",
  usage: "gquiz [category|stop] | gq <letter or answer>",
  section: "games",
  handler,
});
