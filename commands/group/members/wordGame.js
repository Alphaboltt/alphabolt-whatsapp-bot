import { startWordGame, stopWordGame, isWordGameActive, getWordGameStarter } from "../../../features/wordGame.js";
import { getWordGameTop } from "../../../db/wordGameScores.js";
import { GAME_START_REFUSAL, denyGameStart } from "../../../utils/gameGate.js";

const handler = async (sock, msg, from, args, msgInfoObj) => {
  const { sendMessageWTyping, isGroup, senderJid, isGroupAdmin, isOwner, prefix, updateName } = msgInfoObj;

  if (!isGroup) {
    return sendMessageWTyping(from, { text: "❎ The word game is for groups. Add me to a group and try there!" }, { quoted: msg });
  }

  const sub = (args[0] || "").toLowerCase();

  if (sub === "help") {
    const text =
      `🔤 *Word Game*\n━━━━━━━━━━━━━━━━\n` +
      `${prefix}wordgame — start a game. Interested players type *join* (30 seconds to enter).\n\n` +
      `How it works:\n` +
      `• Turn by turn, the bot gives you a random letter (A-Z).\n` +
      `• Reply with a word starting with that letter.\n` +
      `• Minimum length starts at 3 letters, and each length lasts 6 rounds before it moves up: 3, then 4, then 5, and on and on.\n` +
      `• Longer word = more points (points = word length). The longest word of the game gets +5 bonus points.\n` +
      `• 15 seconds per turn. Run out of time and you're OUT.\n` +
      `• You cannot use a word another player has already used.\n` +
      `• Last player standing wins!\n\n` +
      `${prefix}wordgame top — all-time leaderboard\n` +
      `${prefix}wordgame stop — end the current game`;
    return sendMessageWTyping(from, { text }, { quoted: msg });
  }

  if (sub === "top") {
    const top = await getWordGameTop(from, 10);
    if (!top.length) {
      return sendMessageWTyping(from, { text: "🏆 No word game wins yet in this group. Start a game with " + prefix + "wordgame!" }, { quoted: msg });
    }
    const medals = ["🥇", "🥈", "🥉"];
    const lines = top.map(
      (r, i) => `${medals[i] || `${i + 1}.`} ${r.name} — ${r.wins} win${r.wins === 1 ? "" : "s"} (${r.points || 0} points, ${r.words} words, ${r.games} games)`,
    );
    return sendMessageWTyping(
      from,
      { text: `🏆 *Word Game Leaderboard*\n━━━━━━━━━━━━━━━━\n${lines.join("\n")}` },
      { quoted: msg },
    );
  }

  if (sub === "stop") {
    if (!isWordGameActive(from)) {
      return sendMessageWTyping(from, { text: "No word game is running right now." }, { quoted: msg });
    }
    const starter = getWordGameStarter(from);
    if (!isOwner && !isGroupAdmin && senderJid !== starter) {
      return sendMessageWTyping(from, { text: "❎ Only the person who started the game (or a group admin) can stop it." }, { quoted: msg });
    }
    await stopWordGame(sock, from);
    return;
  }

  // Start a game — owner only (2026-12-11)
  if (denyGameStart(msgInfoObj)) {
    return sendMessageWTyping(from, { text: GAME_START_REFUSAL }, { quoted: msg });
  }
  if (isWordGameActive(from)) {
    return sendMessageWTyping(from, { text: `🔤 A word game is already running! Type *join* if entries are still open, or use ${prefix}wordgame stop to end it.` }, { quoted: msg });
  }

  const res = await startWordGame(sock, from, { startedBy: senderJid });
  if (!res.ok) {
    return sendMessageWTyping(from, { text: "❎ Could not start the word game. Try again." }, { quoted: msg });
  }
};

export default () => ({
  cmd: ["wordgame", "words", "lettergame"],
  section: "games",
  desc: "Word game for the group: random letter, minimum length starts at 3 and rises every 6 rounds, longer word = more points, last one standing wins.",
  usage: "wordgame [top|stop|help]",
  handler,
});
