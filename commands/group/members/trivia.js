// -gtrivia (Queen-Riam merge, Phase 1, 2026-12-07).
// One trivia question from OpenTDB (free, no key). First correct answer
// in the group wins. Named -gtrivia because -quiz already claims the
// "trivia" alias for the football quiz.
import { startTrivia, stopTrivia } from "../../../features/triviaGame.js";

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, isGroup } = msgInfoObj;

  if (!isGroup) {
    return sendMessageWTyping(from, { text: "❎ Trivia is for groups. Add me to a group and try there!" }, { quoted: msg });
  }

  const sub = (args[0] || "").toLowerCase();
  if (sub === "stop" || sub === "end") {
    return stopTrivia(sock, from);
  }
  return startTrivia(sock, from);
};

export default () => ({
  cmd: ["gtrivia", "gtriv"],
  desc: "Trivia question from OpenTDB. First correct answer in the group wins.",
  usage: "gtrivia | gtrivia stop",
  section: "games",
  handler,
});
