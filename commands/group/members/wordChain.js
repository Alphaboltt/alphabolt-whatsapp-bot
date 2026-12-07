// -wcg / -wordchain (Queen-Riam merge, Phase 1, 2026-12-07).
// Word Chain Game: reply with a real word starting with the last letter
// of the previous word. Anyone in the chat can play.
import { startGame, stopGame } from "../../../features/wordChain.js";

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping } = msgInfoObj;

  const sub = (args[0] || "").toLowerCase();
  if (sub === "stop" || sub === "end") {
    return stopGame(sock, from);
  }
  return startGame(sock, from);
};

export default () => ({
  cmd: ["wcg", "wordchain", "chain"],
  desc: "Word Chain Game: reply with a word starting with the last letter of the previous word.",
  usage: "wcg | wcg stop",
  section: "games",
  handler,
});
