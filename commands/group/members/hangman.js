// Hangman (Stage 5). Starts a game in this chat; letter guesses are plain
// messages (see features/hangman.js). One game per chat, 6 wrong guesses.
import { t } from "../../../utils/i18n.js";
import { isActive, startGame, stopGame } from "../../../features/hangman.js";
import { GAME_START_REFUSAL, denyGameStart } from "../../../utils/gameGate.js";

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, lang } = msgInfoObj;
  const sub = (args[0] || "").toLowerCase().trim();
  if (sub === "stop") {
    return stopGame(sock, from, lang);
  }
  if (isActive(from)) {
    return sendMessageWTyping(
      from,
      {
        text: t(
          "stage5.features.hangmanAlready",
          lang,
          {},
          "A hangman game is already running here. Reply with a letter to guess.",
        ),
      },
      { quoted: msg },
    );
  }
  // Start a game — owner only (2026-12-11). Letter guesses are unaffected.
  if (denyGameStart(msgInfoObj)) {
    return sendMessageWTyping(from, { text: GAME_START_REFUSAL }, { quoted: msg });
  }
  return startGame(sock, from, lang);
};

export default () => ({
  cmd: ["hangman"],
  desc: "Start a hangman game. Reply with one letter to guess.",
  usage: "hangman | hangman stop",
  section: "games",
  handler,
});
