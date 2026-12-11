// -gtrivia (Queen-Riam merge, Phase 1, 2026-12-07).
// One trivia question from OpenTDB (free, no key). First correct answer
// in the group wins. Named -gtrivia because -quiz already claims the
// "trivia" alias for the football quiz.
import { startTrivia, stopTrivia } from "../../../features/triviaGame.js";
import { GAME_START_REFUSAL, denyGameStart } from "../../../utils/gameGate.js";

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, isGroup, senderJid } = msgInfoObj;

  if (!isGroup) {
    return sendMessageWTyping(from, { text: "❎ Trivia is for groups. Add me to a group and try there!" }, { quoted: msg });
  }

  const sub = (args[0] || "").toLowerCase();
  if (sub === "stop" || sub === "end") {
    return stopTrivia(sock, from);
  }
  // Start a question — owner only (2026-12-11). Answering is unaffected.
  if (denyGameStart(msgInfoObj)) {
    return sendMessageWTyping(from, { text: GAME_START_REFUSAL }, { quoted: msg });
  }
  return startTrivia(sock, from, senderJid);
};

export default () => ({
  cmd: ["gtrivia", "gtriv"],
  desc: "Trivia question from OpenTDB. First correct answer in the group wins.",
  usage: "gtrivia | gtrivia stop",
  section: "games",
  handler,
});
