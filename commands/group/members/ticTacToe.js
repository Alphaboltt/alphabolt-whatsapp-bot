// -ttt (Queen-Riam merge, Phase 1, 2026-12-07).
// Tic-tac-toe, 2 players in the group. First player types -ttt to open a
// game, someone else types -ttt to join, then both type 1-9 to play.
import { startOrJoin, stopGame } from "../../../features/ticTacToe.js";

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, isGroup, senderJid, isOwner, isGroupAdmin } = msgInfoObj;

  if (!isGroup) {
    return sendMessageWTyping(from, { text: "❎ TicTacToe is for groups. Add me to a group and try there!" }, { quoted: msg });
  }

  const sub = (args[0] || "").toLowerCase();
  if (sub === "stop" || sub === "end") {
    return stopGame(sock, from, senderJid, isOwner, isGroupAdmin);
  }
  return startOrJoin(sock, from, senderJid, msgInfoObj.updateName);
};

export default () => ({
  cmd: ["ttt", "tictactoe"],
  desc: "Tic-tac-toe: -ttt to start, someone else -ttt to join, then type 1-9 to play.",
  usage: "ttt | ttt stop",
  section: "games",
  handler,
});
